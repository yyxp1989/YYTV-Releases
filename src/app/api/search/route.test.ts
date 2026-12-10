import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST } from './route';
import { GET as readDetail } from '../detail/route';
import { SESSION_COOKIE, signSession } from '@/lib/auth';
import type { SearchResponse, SearchStreamEvent, SourceConfig } from '@/lib/types';

/**
 * 聚合搜索接口单测：跨源聚合、同源去重、精确命中置顶、成人内容过滤、
 * 失败源不影响整体、SSRF 字面量拒绝。上游一律 mock fetch，无真实网络。
 */

function cmsList(items: Array<Record<string, unknown>>, pagecount = 1): string {
  return JSON.stringify({ code: 1, pagecount, list: items });
}

/** 按 URL 分发的上游 mock：cms-a 正常、cms-b 500、cms-c 与 a 有重叠条目 */
function mockUpstream(): void {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('cms-a.example')) {
      return new Response(
        cmsList([
          { vod_id: 1, vod_name: '测试剧', type_name: '国产剧' },
          { vod_id: 2, vod_name: '测试剧外传', type_name: '国产剧' },
          { vod_id: 3, vod_name: '福利速递', type_name: '福利视频' },
          // 同源同 vod_id 的重复条目：聚合时须按 sourceKey_vodId 去重
          { vod_id: 1, vod_name: '测试剧', type_name: '国产剧' },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('cms-b.example')) {
      return new Response('server error', { status: 500 });
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fn);
}

function makeRequest(body: unknown, stream = false): Request {
  const { token } = signSession();
  return new Request(`https://local.test/api/search${stream ? '?stream=1' : ''}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      cookie: `${SESSION_COOKIE}=${token}`,
    },
    body: JSON.stringify(body),
  });
}

const SOURCES = [
  { key: 'a', name: '源A', url: 'https://cms-a.example.com/api.php' },
  { key: 'b', name: '源B', url: 'https://cms-b.example.com/api.php' },
];

beforeAll(() => {
  process.env.PASSWORD = 'test-password-123';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('POST /api/search', () => {
  it('聚合多源结果：同源去重、成人内容过滤、失败源进 failures', async () => {
    mockUpstream();
    const res = await POST(makeRequest({ wd: '测试剧', sources: SOURCES, filterAdult: true }));
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      list: Array<{ sourceKey: string; vodId: string; name: string }>;
      failures: Array<{ sourceKey: string; error: string }>;
    };

    // 源A 的 4 条 → 去重后 2 条有效 + 成人条目被过滤
    const aItems = data.list.filter((i) => i.sourceKey === 'a');
    expect(aItems).toHaveLength(2);
    expect(aItems.map((i) => i.vodId).sort()).toEqual(['1', '2']);

    // 源B 500 → 记入 failures，不影响源A 的结果
    expect(data.failures).toHaveLength(1);
    expect(data.failures[0].sourceKey).toBe('b');
    expect(data.failures[0].error).toContain('500');
  });

  it('局域网缩小栏目范围时过滤普通聚合结果及逐源推送', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(cmsList([
      { vod_id: 10, vod_name: '栏目验收电影', type_name: '剧情片' },
      { vod_id: 11, vod_name: '栏目验收动漫', type_name: '国产动漫' },
    ]))));
    const body = { wd: '栏目验收', sources: [{ ...SOURCES[0], vodKinds: ['movie', 'anime'] }] };
    const stream = makeRequest(body, true);
    stream.headers.set('x-yytv-lan-vod-kinds', 'anime');
    const response = await POST(stream);
    expect(response.status).toBe(200);
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line) as SearchStreamEvent);
    expect(events.map(event => event.type)).toEqual(['source', 'done']);
    expect(events.map(event => event.list.map(item => item.vodId))).toEqual([['11'], ['11']]);
    const blocked = makeRequest({ ...body, kind: 'movie' });
    blocked.headers.set('x-yytv-lan-vod-kinds', 'anime');
    expect((await POST(blocked)).status).toBe(404);
  });

  it('精确命中（忽略标点差异）排在最前', async () => {
    mockUpstream();
    const res = await POST(makeRequest({ wd: '测试剧', sources: [SOURCES[0]], filterAdult: true }));
    const data = (await res.json()) as { list: Array<{ name: string }> };
    expect(data.list[0]?.name).toBe('测试剧');
  });

  it('内网字面量地址在发起请求前被 SSRF 校验拒绝', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const res = await POST(
      makeRequest({
        wd: 'x',
        sources: [{ key: 'evil', name: '内网', url: 'http://192.168.1.100/api.php' }],
        filterAdult: false,
      })
    );
    const data = (await res.json()) as { failures: Array<{ sourceKey: string; error: string }> };
    expect(data.failures[0]?.sourceKey).toBe('evil');
    // 上游一次请求都不应发生
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('stream=1 以 NDJSON 逐源推送并以 done 事件收尾', async () => {
    mockUpstream();
    // 用不同源地址避开同键短缓存，保留有实际匹配结果的关键词。
    const sourcesForStream = SOURCES.map((source) => ({ ...source, url: source.url + '/stream' }));
    const res = await POST(makeRequest({ wd: '测试剧', sources: sourcesForStream, filterAdult: true }, true));
    expect(res.status).toBe(200);
    const text = await res.text();
    const lines = text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type: string; sourceKey?: string });
    const sources = lines.filter((l) => l.type === 'source');
    const done = lines.filter((l) => l.type === 'done');
    // 每个源恰好一条 source 事件（含失败的源B），最后一条是 done
    expect(sources.map((l) => l.sourceKey).sort()).toEqual(['a', 'b']);
    expect(done).toHaveLength(1);
    expect(lines[lines.length - 1].type).toBe('done');
  });

  it('cancels active sources and skips backup sources when the client closes the stream', async () => {
    let started!: () => void;
    let stopped!: () => void;
    const scanning = new Promise<void>(resolve => { started = resolve; });
    const cancelled = new Promise<void>(resolve => { stopped = resolve; });
    const fetchSpy = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
      const signal = init!.signal!;
      signal.addEventListener('abort', () => { stopped(); reject(signal.reason); }, { once: true });
      started();
    }));
    vi.stubGlobal('fetch', fetchSpy);
    const sources = [{ ...SOURCES[0], preferred: true }, SOURCES[1]];
    const response = await POST(makeRequest({ wd: '关窗取消测试', sources }, true));
    await scanning;
    const reader = response.body!.getReader();
    await reader.cancel();
    await cancelled;
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('普通搜索逐源、最终与缓存结果均隔离成人条目（旧过滤参数：%s）', async (filterAdult) => {
    const sources: SourceConfig[] = [
      { key: 'good', name: '有效源', url: `https://cms.example.com/consistent-${filterAdult}` },
      { key: 'bad', name: '失败源', url: `https://cms.example.com/failed-${filterAdult}` },
    ];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/failed-')) return new Response('unavailable', { status: 500 });
      return new Response(cmsList([
        { vod_id: 1, vod_name: '赛博朋克：边缘行者第二季', type_name: '动漫' },
        { vod_id: 1, vod_name: '赛博朋克：边缘行者第二季', type_name: '动漫' },
        { vod_id: 2, vod_name: '10月17日德甲联赛', type_name: '足球' },
        { vod_id: 3, vod_name: '', type_name: '动漫' },
        { vod_id: 4, vod_name: '赛博朋克：边缘行者第二季', type_name: '福利视频' },
      ]), { headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const body = { wd: '赛博朋克：边缘行者 2', sources, filterAdult };
    const stream = await POST(makeRequest(body, true));
    const events = (await stream.text()).trim().split('\n').map((line) => JSON.parse(line) as SearchStreamEvent);
    const good = events.find((event) => event.type === 'source' && event.sourceKey === 'good');
    const failed = events.find((event) => event.type === 'source' && event.sourceKey === 'bad');
    const done = events.find((event) => event.type === 'done');
    const ids = ['1'];
    expect(good?.list.map((item) => item.vodId)).toEqual(ids);
    expect(good).toMatchObject({ type: 'source', sourceKey: 'good', ok: true, ms: expect.any(Number) });
    expect(failed).toMatchObject({ type: 'source', sourceKey: 'bad', ok: false, list: [], error: 'HTTP 500' });
    expect(done).toMatchObject({ type: 'done', list: good?.list, failures: [{ sourceKey: 'bad', error: 'HTTP 500' }] });

    // Partial failures must be rechecked, never cached as a complete search.
    const calls = fetchSpy.mock.calls.length;
    const json = await POST(makeRequest(body));
    const cached = await json.json() as SearchResponse;
    expect(cached.list).toEqual(good?.list);
    expect(cached.failures).toEqual(done?.type === 'done' ? done.failures : undefined);
    const cachedStream = await POST(makeRequest(body, true));
    const retriedEvents = (await cachedStream.text()).trim().split('\n').map((line) => JSON.parse(line));
    expect(retriedEvents.at(-1)).toEqual(done);
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(calls);

    // Fully successful searches still share a cache between JSON and streaming clients.
    const healthyBody = { ...body, sources: [sources[0]] };
    await POST(makeRequest(healthyBody));
    const healthyCalls = fetchSpy.mock.calls.length;
    const healthyStream = await POST(makeRequest(healthyBody, true));
    expect((await healthyStream.text()).trim().split('\n').map(line => JSON.parse(line))).toEqual([{ type: 'done', list: good?.list, failures: [] }]);
    expect(fetchSpy).toHaveBeenCalledTimes(healthyCalls);

    // 新地址走非缓存 JSON 分支，仍须得到相同的筛选结果。
    const fresh = await POST(makeRequest({ ...body, sources: sources.map((source) => ({ ...source, url: source.url + '/fresh' })) }));
    const freshData = await fresh.json() as SearchResponse;
    expect(freshData.list.map((item) => item.vodId)).toEqual(ids);
    expect(freshData.failures).toEqual(cached.failures);
  });

  it('没有相关结果时，各响应模式均保留空列表', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(cmsList([
      { vod_id: 1, vod_name: '10月17日德甲联赛', type_name: '足球' },
      { vod_id: 2, vod_name: '', type_name: '动漫' },
    ]))));
    const body = {
      wd: '赛博朋克：边缘行者 2',
      sources: [{ key: 'empty', name: '不相关源', url: 'https://cms.example.com/no-relevant-results' }],
    };
    const res = await POST(makeRequest(body, true));
    const events = (await res.text()).trim().split('\n').map((line) => JSON.parse(line) as SearchStreamEvent);
    expect(events).toHaveLength(2);
    for (const event of events) expect(event.list).toEqual([]);
    expect(events[0]).toMatchObject({ type: 'source', ok: true });
    expect(events[1]).toMatchObject({ type: 'done', failures: [] });
    const cached = await POST(makeRequest(body));
    expect(await cached.json()).toEqual({ list: [], failures: [] });
    const cachedStream = await POST(makeRequest(body, true));
    const rechecked = (await cachedStream.text()).trim().split('\n').map(line => JSON.parse(line));
    expect(rechecked).toHaveLength(2);
    expect(rechecked.at(-1)).toEqual({ type: 'done', list: [], failures: [] });
    const fresh = await POST(makeRequest({ ...body, sources: [{ ...body.sources[0], url: body.sources[0].url + '/fresh' }] }));
    expect(await fresh.json()).toEqual({ list: [], failures: [] });
  });

  it('未登录返回 401，未配置密码返回 503', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const saved = process.env.PASSWORD;
    delete process.env.PASSWORD;
    try {
      const noPassword = await POST(makeRequest({ wd: 'x', sources: SOURCES }));
      expect(noPassword.status).toBe(503);
    } finally {
      process.env.PASSWORD = saved;
    }
    const noCookie = new Request('https://local.test/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wd: 'x', sources: SOURCES }),
    });
    const unauthorized = await POST(noCookie);
    expect(unauthorized.status).toBe(401);
  });
});

it.each([false, true])('retries a transient empty source once within the original request (stream=%s)', async stream => {
  const source = { key: 'transient', name: '短暂空结果', url: `https://cms.example.com/empty-then-ready-${stream}` };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(cmsList([]))).mockResolvedValueOnce(new Response(cmsList([{ vod_id: 1, vod_name: '瞬时空结果剧集' }])));
  vi.stubGlobal('fetch', fetch);
  const response = await POST(makeRequest({ wd: '瞬时空结果剧集', sources: [source], kind: 'tv' }, stream));
  const result = stream ? JSON.parse((await response.text()).trim().split('\n').at(-1)!) : await response.json();
  expect(result.list).toHaveLength(1); expect(result.failures).toEqual([]); expect(fetch).toHaveBeenCalledTimes(2);
});

it('does not retain an empty/failed search when the user retries, and does not retry permanent 403 errors', async () => {
  const source = { key: 'recheck', name: '手动重试', url: 'https://cms.example.com/recheck-notfound' };
  let ready = false;
  const fetch = vi.fn(async () => new Response(ready ? cmsList([{ vod_id: 1, vod_name: '重新查询剧集' }]) : 'Forbidden', { status: ready ? 200 : 403 }));
  vi.stubGlobal('fetch', fetch);
  const body = { wd: '重新查询剧集', sources: [source], kind: 'tv' };
  expect((await (await POST(makeRequest(body))).json()).list).toEqual([]); expect(fetch).toHaveBeenCalledTimes(1);
  ready = true;
  expect((await (await POST(makeRequest(body))).json()).list).toHaveLength(1); expect(fetch).toHaveBeenCalledTimes(2);
});

it('does not cache an exhausted empty result when the source recovers on a later user retry', async () => {
  const source = { key: 'empty-recheck', name: '空结果重试', url: 'https://cms.example.com/empty-recheck-next-request' };
  let ready = false;
  const fetch = vi.fn(async () => new Response(cmsList(ready ? [{ vod_id: 1, vod_name: '空结果后再次查询' }] : [])));
  vi.stubGlobal('fetch', fetch);
  const body = { wd: '空结果后再次查询', sources: [source], kind: 'tv' };
  expect((await (await POST(makeRequest(body))).json()).list).toEqual([]); expect(fetch).toHaveBeenCalledTimes(2);
  ready = true;
  expect((await (await POST(makeRequest(body))).json()).list).toHaveLength(1); expect(fetch).toHaveBeenCalledTimes(3);
});

it('retries temporary server errors but stops after one retry on a persistently empty source', async () => {
  const sources = [
    { key: 'recover', name: '恢复', url: 'https://cms.example.com/transient-503' },
    { key: 'empty-forever', name: '持续空', url: 'https://cms.example.com/persistent-empty' },
  ];
  let attempts = 0;
  const fetch = vi.fn(async (url: RequestInfo | URL) => String(url).includes('transient-503') ? (++attempts === 1 ? new Response('Unavailable', { status: 503 }) : new Response(cmsList([{ vod_id: 1, vod_name: '临时服务失败' }]))) : new Response(cmsList([])));
  vi.stubGlobal('fetch', fetch);
  const result = await (await POST(makeRequest({ wd: '临时服务失败', sources }))).json();
  expect(result.list).toHaveLength(1); expect(result.failures).toEqual([]); expect(fetch).toHaveBeenCalledTimes(4);
});

describe('anime-only sources stay outside movie and TV requests', () => {
  it('skips anime sites before any request, for both regular and streaming searches', async () => {
    const sources = [{ key: 'xifan', name: '稀饭动漫 Next', url: 'https://api.xifanacg.com' }, { key: '2k', name: '2k动漫', url: 'https://www.2kdm.com' }, { key: 'sakura', name: '樱花动漫', url: 'https://anime.example/api' }];
    for (const kind of ['movie', 'tv', undefined]) {
      for (const stream of [false, true]) {
        const upstream = vi.fn(); vi.stubGlobal('fetch', upstream);
        const res = await POST(makeRequest({ wd: '分组隔离检查', sources, kind }, stream));
        expect(res.status).toBe(200);
        const body = await res.text(); expect(body).toContain('"list":[]'); expect(body).toContain('"failures":[]');
        expect(upstream).not.toHaveBeenCalled();
      }
    }
  });
});
it('queries preferred anime providers before general backups, and can explicitly inspect all sources', async () => {
  const sources=[{key:'two-k',name:'2k动漫',url:'https://www.2kdm.com',preferred:true},SOURCES[0]];
  for(const [name,empty,includeBackups] of [['优先验收',false,false],['回退验收',true,false],['完整检查',false,true]] as const){
    const fetch=vi.fn(async(input:RequestInfo|URL)=>String(input).includes('2kdm.com')?new Response(JSON.stringify({list:empty?[]:[{id:1,name}]})):new Response(cmsList([{vod_id:2,vod_name:name}])));vi.stubGlobal('fetch',fetch);
    const response=await POST(makeRequest({wd:name,sources,kind:'anime',includeBackups}));expect(response.status).toBe(200);const body=await response.json();expect(body.list.length).toBeGreaterThan(0);
    expect(fetch.mock.calls.some(([url])=>String(url).includes('cms-a.example'))).toBe(empty||includeBackups);
  }
});

it('honors configurable priorities for movie and TV, and does not reuse the cache after a preference change', async () => {
  for (const kind of ['movie', 'tv', 'anime']) {
    const wd = `自选优先-${kind}`;
    const fetch = vi.fn(async () => new Response(cmsList([{ vod_id: 42, vod_name: wd }])));
    vi.stubGlobal('fetch', fetch);
    const sources = SOURCES.map(source => ({ ...source, preferred: source.key === 'b' }));
    const first = await (await POST(makeRequest({ wd, sources, kind }))).json();
    expect(first.list.map((item: { sourceKey: string }) => item.sourceKey)).toEqual(['b']);
    expect(fetch.mock.calls).toHaveLength(1);
    const swapped = sources.map(source => ({ ...source, preferred: !source.preferred }));
    const second = await (await POST(makeRequest({ wd, sources: swapped, kind }, true))).text();
    expect(second).toContain('"sourceKey":"a"');
    expect(second).not.toContain('"sourceKey":"b"');
    expect(fetch.mock.calls).toHaveLength(2);
  }
});

it('reads adult category IDs on a mixed source and excludes its regular rows from search and browse', async () => {
  const mixed = { key: 'scope-mixed', name: '综合源', url: 'https://cms.example.com/scope-mixed', vodKinds: ['movie'],
    adultCatalog: { ids: ['31'], names: [] } };
  const adultOnly = { key: 'scope-adult', name: '分类源', url: 'https://cms.example.com/scope-adult', adultOnly: true };
  const ordinary = { key: 'scope-regular', name: '普通源', url: 'https://cms.example.com/scope-regular', vodKinds: ['movie'] };
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('scope-adult')) return new Response(cmsList([{ vod_id: 3, vod_name: '验收条目' }]));
    const ordinaryRow = { vod_id: 1, vod_name: '验收条目', type_id: 11, type_name: '普通分类' };
    const adultRow = { vod_id: 2, vod_name: '验收条目', type_id: 31, type_name: '短剧' };
    return new Response(cmsList(url.pathname.endsWith('scope-mixed') ? [ordinaryRow, adultRow] : [ordinaryRow]));
  });
  vi.stubGlobal('fetch', fetchSpy);
  const sources = [ordinary, mixed, adultOnly];
  const request = (body: Record<string, unknown>) => POST(makeRequest({ sources, ...body })).then(result => result.json() as Promise<SearchResponse>);
  expect((await request({ wd: '', kind: 'adult', browsePage: 2 })).list.map(row => row.vodId).sort()).toEqual(['2', '3']);
  const browsed = fetchSpy.mock.calls.map(([input]) => new URL(String(input)));
  expect(browsed.every(url => url.searchParams.get('pg') === '2' && !url.searchParams.has('wd'))).toBe(true);
  expect(browsed.find(url => url.pathname.endsWith('scope-mixed'))?.searchParams.get('t')).toBe('31');
  expect(browsed.some(url => url.pathname.endsWith('scope-regular'))).toBe(false);
  expect((await request({ wd: '验收条目', kind: 'adult' })).list.map(row => row.vodId).sort()).toEqual(['2', '3']);
  expect((await request({ wd: '验收条目', kind: 'movie' })).list.map(row => row.vodId)).toEqual(['1', '1']);
});

it('scopes H search, browsing and detail to the confirmed source categories', async () => {
  const film = { ids: ['31'], names: ['日本无码'] };
  const anime = { ids: ['32'], names: ['里番动漫'] };
  const mixed = { key: 'h-mixed', name: '综合源', url: 'https://cms.example.com/h-mixed',
    adultCatalog: { ids: ['31', '32'], names: [...film.names, ...anime.names] }, hCatalogs: { movie: film, anime } };
  const movieOnly = { key: 'h-film', name: '影片源', url: 'https://cms.example.com/h-film',
    adultCatalog: film, hCatalogs: { movie: film } };
  const hg = { key: 'h-huangguo', name: '黄果短剧', url: 'https://hg.example.com/package.json', hg: {
    id: 'com.hghubx.huangguo', origin: 'https://hg.example.com', name: '黄果短剧', version: '1', apiVersion: '1',
    channels: [{ id: 'manju', label: 'AI成人漫剧', kind: 'video' }],
  } };
  const rows = [
    { vod_id: 1, vod_name: '验收样本甲', type_id: 31, type_name: '日本无码' },
    { vod_id: 2, vod_name: '验收样本乙', type_id: 32, type_name: '里番动漫',
      vod_play_from: 'fixture', vod_play_url: '第1集$https://media.example.com/h-split.m3u8' },
    { vod_id: 3, vod_name: '验收样本丙', type_id: 33, type_name: '日本无码' },
  ];
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'hg.example.com') return Response.json({ status: 1, data: { items: [
      { id: 4, title: '验收短剧', channel_id: 'manju' },
      { id: 5, title: '越界的影片', cate_name: '影片' },
    ], pagination: { pages: 1 } } });
    const id = url.searchParams.get('ids');
    return new Response(cmsList(id ? rows.filter(row => String(row.vod_id) === id) : rows));
  });
  vi.stubGlobal('fetch', fetchSpy);
  const sources = [mixed, movieOnly, hg];
  const request = (body: Record<string, unknown>) => POST(makeRequest({ sources, kind: 'adult', ...body })).then(result => result.json() as Promise<SearchResponse>);
  expect((await request({ wd: '验收样本', hSection: 'anime' })).list).toMatchObject([{ vodId: '2', hSection: 'anime' }]);
  const calls = () => fetchSpy.mock.calls.map(([input]) => new URL(String(input)));
  expect(calls().map(url => [url.pathname, url.searchParams.get('wd'), url.searchParams.get('t')])).toEqual([['/h-mixed', '验收样本', '32']]);

  fetchSpy.mockClear();
  expect((await request({ wd: '', hSection: 'movie', browsePage: 1 })).list).toMatchObject([
    { vodId: '1', hSection: 'movie' }, { vodId: '1', hSection: 'movie' },
  ]);
  expect(calls().map(url => url.searchParams.get('t'))).toEqual(['31', '31']);

  fetchSpy.mockClear();
  expect((await request({ wd: '', hSection: 'short', browsePage: 1 })).list).toMatchObject([{ vodId: '4', name: '验收短剧' }]);
  expect(calls().map(url => url.hostname)).toEqual(['hg.example.com']);

  fetchSpy.mockClear();
  const detail = (hSection: 'movie' | 'anime') => {
    const url = new URL('https://local.test/api/detail');
    url.search = new URLSearchParams({ kind: 'adult', hSection, id: '2', source: JSON.stringify(mixed) }).toString();
    return readDetail(new Request(url, { headers: { cookie: `${SESSION_COOKIE}=${signSession().token}` } }));
  };
  expect((await detail('anime')).status).toBe(200);
  expect((await detail('movie')).status).toBe(403);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it('matches H film catalogue numbers before title filtering and refreshes existing results', async () => {
  const film = { ids: ['61'], names: ['日本无码'] };
  const source = { key: 'h-number', name: '番号测试源', url: 'https://cms.example.com/h-number',
    adultCatalog: film, hCatalogs: { movie: film } };
  const rows = [
    { vod_id: 1, vod_name: 'XY-44 示例', type_id: 61 },
    { vod_id: 2, vod_name: '独立番号', vod_number: 'XY-044', type_id: 61 },
    { vod_id: 3, vod_name: '别名番号', vod_sub: 'XY-044', type_id: 61 },
    { vod_id: 4, vod_name: 'XY-440 不同番号', type_id: 61 },
    { vod_id: 5, vod_name: 'XY-044 其他类目', type_id: 62 },
  ];
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const wd = new URL(String(input)).searchParams.get('wd');
    return new Response(cmsList(wd === 'XY-44' ? rows : [rows[3]]));
  });
  vi.stubGlobal('fetch', fetchSpy);
  const body = { wd: 'XY-044', kind: 'adult', hSection: 'movie', sources: [source], exactMovieNumber: true };
  const ids = async () => {
    const response = await POST(makeRequest(body));
    return (await response.json() as SearchResponse).list.map(row => row.vodId).sort();
  };
  expect(await ids()).toEqual(['1', '2', '3']);
  expect(fetchSpy.mock.calls.map(([input]) => {
    const params = new URL(String(input)).searchParams;
    return [params.get('wd'), params.get('t')];
  })).toEqual([['XY-044', '61'], ['XY-44', '61']]);
  rows.push({ vod_id: 6, vod_name: '刚添加的影片', vod_number: 'XY-044', type_id: 61 });
  expect(await ids()).toEqual(['1', '2', '3', '6']);
  expect((await POST(makeRequest({ ...body, hSection: 'anime' }))).status).toBe(400);
});

it('preserves near H film titles and aliases only for the scoped fuzzy lookup', async () => {
  const film = { ids: ['69'], names: ['成人影片'] };
  const source = { key: 'h-fuzzy-title', name: '片名测试源', url: 'https://cms.example.com/h-fuzzy-title',
    adultCatalog: film, hCatalogs: { movie: film } };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(cmsList([
    { vod_id: 1, vod_name: '海风吹过旧灯楼', type_id: 69 },
    { vod_id: 2, vod_name: '另一片名', vod_sub: '海风吹过舊燈塔', type_id: 69 },
    { vod_id: 3, vod_name: '海风吹过旧灯塔[预告]', type_id: 69 },
    { vod_id: 4, vod_name: '邻村夜色', type_id: 69 },
    { vod_id: 5, vod_name: '海风吹过旧灯塔', type_id: 70 },
  ]))));
  const body = { wd: '海风吹过旧灯塔', kind: 'adult', hSection: 'movie', sources: [source] };
  const fuzzy = await POST(makeRequest({ ...body, fuzzyMovieTitle: true }));
  expect((await fuzzy.json() as SearchResponse).list.map(row => row.vodId).sort()).toEqual(['1', '2']);
  const standard = await POST(makeRequest(body));
  expect((await standard.json() as SearchResponse).list.some(row => row.vodId === '1')).toBe(false);
  expect((await POST(makeRequest({ ...body, fuzzyMovieTitle: true, hSection: 'anime' }))).status).toBe(400);
});

it('finds H films from exact actor credits, with a bounded catalogue fallback for title-only sources', async () => {
  const film = { ids: ['81'], names: ['成人影片'] };
  const anime = { ids: ['82'], names: ['里番动漫'] };
  const source = { key: 'h-cast', name: '演员测试源', url: 'https://cms.example.com/h-cast',
    adultCatalog: { ids: ['81', '82'], names: [...film.names, ...anime.names] }, hCatalogs: { movie: film, anime } };
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.searchParams.has('wd')) return new Response(cmsList([
      { vod_id: 1, vod_name: '林月', type_id: 81, type_name: '成人影片', vod_actor: '李星' },
    ]));
    if (url.searchParams.get('pg') === '1') return new Response(cmsList([
      { vod_id: 2, vod_name: '晨光', type_id: 81, type_name: '成人影片', vod_actor: '主演：林月、李星' },
      { vod_id: 3, vod_name: '旧路', type_id: 81, type_name: '成人影片', vod_actor: '林月明' },
      { vod_id: 4, vod_name: '越界动漫', type_id: 82, type_name: '里番动漫', vod_actor: '林月' },
    ], 4));
    return new Response(cmsList([{ vod_id: 5, vod_name: '春野', type_id: 81, type_name: '成人影片', vod_actor: '李星 林月' }], 4));
  });
  vi.stubGlobal('fetch', fetchSpy);
  const body = { wd: '林月', kind: 'adult', hSection: 'movie', sources: [source] };
  const titles = async (extra: Record<string, unknown>) => {
    const result = await POST(makeRequest({ ...body, ...extra }));
    return (await result.json() as SearchResponse).list.map(row => row.vodId).sort();
  };
  expect(await titles({})).toEqual(['1']);
  fetchSpy.mockClear();
  expect(await titles({ castOnly: true })).toEqual(['2', '5']);
  expect(fetchSpy.mock.calls.map(([input]) => {
    const url = new URL(String(input));
    return [url.searchParams.get('t'), url.searchParams.get('pg'), url.searchParams.get('wd')];
  })).toEqual([['81', '1', '林月'], ['81', '1', null], ['81', '2', null]]);
  expect(await titles({})).toEqual(['1']);
  expect((await POST(makeRequest({ ...body, hSection: 'anime', castOnly: true }))).status).toBe(400);
});

it('reports more browse pages until the final upstream page and allows retry on a total source failure', async () => {
  const source = { key: 'waterfall', name: '分页源', url: 'https://cms.example.com/waterfall', adultOnly: true };
  const request = (browsePage: number) => POST(makeRequest({ wd: '', kind: 'adult', browsePage, sources: [source] }));
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const page = Number(new URL(String(input)).searchParams.get('pg'));
    if (page === 3) return new Response('暂时不可用', { status: 503 });
    return new Response(cmsList([{ vod_id: page, vod_name: '分页验收条目' }], 2));
  }));
  expect(await (await request(1)).json()).toMatchObject({ hasMore: true });
  expect(await (await request(2)).json()).toMatchObject({ hasMore: false });
  expect((await request(3)).status).toBe(502);
});

it('browses all configured categories beyond page twenty and retries only failed categories', async () => {
  const source = { key: 'wide', name: '多类目源', url: 'https://cms.example.com/wide',
    adultCatalog: { ids: ['31', '32', '33', '34', '35'], names: [] } };
  let recovered = false;
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const params = new URL(String(input)).searchParams;
    const category = params.get('t');
    expect(params.get('pg')).toBe('21');
    if (category === '35' && !recovered) return new Response(null, { status: 503 });
    return new Response(cmsList([{ vod_id: Number(category), type_id: Number(category), vod_name: '样例' }], category === '35' ? 23 : 21));
  });
  vi.stubGlobal('fetch', fetchSpy);
  const browse = () => POST(makeRequest({ wd: '', sources: [source], kind: 'adult', browsePage: 21 })).then(res => res.json() as Promise<SearchResponse>);
  const partial = await browse();
  expect(partial.list).toHaveLength(4);
  expect(partial.failures).toHaveLength(1);
  expect(partial.hasMore).toBe(true);
  recovered = true;
  const complete = await browse();
  expect(complete.list).toHaveLength(5);
  expect(complete.failures).toEqual([]);
  expect(complete.hasMore).toBe(true);
  expect(fetchSpy).toHaveBeenCalledTimes(6);
});

it('includes sources after the first fifty in the streaming search', async () => {
  const sources = Array.from({ length: 51 }, (_, index) => ({
    key: `coverage-${index}`, name: `测试源 ${index}`, url: `https://cms.example.com/coverage/${index}`,
  }));
  const visited = new Set<string>();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    visited.add(path);
    return new Response(cmsList([{ vod_id: 1, vod_name: path.endsWith('/50') ? '唯一命中' : '其余条目' }]));
  }));
  const response = await POST(makeRequest({ wd: '唯一命中', sources, includeBackups: true }, true));
  const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line) as SearchStreamEvent);
  expect(visited.size).toBe(51);
  expect(events.at(-1)).toMatchObject({ type: 'done', list: [expect.objectContaining({ sourceKey: 'coverage-50' })] });
});

it('respects a mixed source category switch in both homepage and scoped search without reusing the old cache', async () => {
  const url = 'https://category-switch.example.com/api.php';
  const source: SourceConfig = { key: 'mixed-switch', name: '综合源', url, vodKinds: ['movie', 'tv'] };
  const fetch = vi.fn(async () => new Response(cmsList([
    { vod_id: 1, vod_name: '片库样本电影', type_id: 11, type_name: '欧美' },
    { vod_id: 2, vod_name: '片库样本剧集', type_id: 22, type_name: '电视剧' },
    { vod_id: 3, vod_name: '片库样本电影二', type_name: '伦理片' },
  ])));
  vi.stubGlobal('fetch', fetch);
  const query = async (options: object) => ((await (await POST(makeRequest({
    wd: '片库样本', sources: [source], ...options,
  }))).json()) as SearchResponse).list.map(row => row.vodId).sort();
  expect(await query({})).toEqual(['1', '2', '3']);
  const disabled = { ...source, vodKinds: ['tv'], disabledVodKinds: ['movie'], disabledVodClassIds: ['11'] };
  expect(await query({ sources: [disabled] })).toEqual(['2']);
  expect(await query({ sources: [disabled], kind: 'tv' })).toEqual(['2']);
  expect(await query({ sources: [disabled], kind: 'movie' })).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(3);
});
