import { afterEach, describe, expect, it, vi } from 'vitest';
import { decryptSegment, PauseResumeController, runDownloadJob, type DownloadJobOptions, type DownloadProgress } from './m3u8-downloader';
import { parseM3u8Playlist } from './m3u8-parse';
import { analyzeAdPlaylist, applyAdFilter } from './hls-ad-filter';

const KEY = crypto.getRandomValues(new Uint8Array(16));
const asBuf = (v: Uint8Array): BufferSource => v.buffer as ArrayBuffer;
const PLAINTEXT = crypto.getRandomValues(new Uint8Array(188 * 3));

async function encryptForIv(plaintext: BufferSource, iv: Uint8Array): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey('raw', asBuf(KEY), 'AES-CBC', false, ['encrypt']);
  return crypto.subtle.encrypt({ name: 'AES-CBC', iv: asBuf(iv) }, cryptoKey, plaintext);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('decryptSegment', () => {
  it('显式 IV：密文往返还原明文', async () => {
    const cipher = await encryptForIv(PLAINTEXT, new Uint8Array(16).fill(0xab));
    const out = await decryptSegment(cipher, asBuf(KEY), 'ab'.repeat(16), 0, 0);
    expect(new Uint8Array(out)).toEqual(PLAINTEXT);
  });

  it('无 IV 属性：IV = mediaSequence + 分片序号（16 字节大端），逐分片递增', async () => {
    // 分片 0（媒体序列号 5 → IV=5）与分片 1（IV=6）用各自正确的 IV 加密
    const ivOf = (seq: number) => {
      const iv = new Uint8Array(16);
      iv[15] = seq;
      return iv;
    };
    const cipher0 = await encryptForIv(PLAINTEXT, ivOf(5));
    const cipher1 = await encryptForIv(PLAINTEXT, ivOf(6));

    const out0 = await decryptSegment(cipher0, asBuf(KEY), undefined, 5, 0);
    expect(new Uint8Array(out0)).toEqual(PLAINTEXT);
    const out1 = await decryptSegment(cipher1, asBuf(KEY), undefined, 5, 1);
    expect(new Uint8Array(out1)).toEqual(PLAINTEXT);
  });

  it('回归：旧实现恒用零向量 IV——对非零序列号分片解密必然失败', async () => {
    // 分片按正确 IV=6 加密；旧实现对无 IV 属性的 KEY 恒用零向量 → 解不出明文
    const cipher = await encryptForIv(PLAINTEXT, ivOf6());
    const zeroIv = '00'.repeat(16);
    const out = await decryptSegment(cipher, asBuf(KEY), zeroIv, 5, 1).catch(
      () => new ArrayBuffer(0)
    );
    const same =
      out.byteLength === PLAINTEXT.byteLength &&
      new Uint8Array(out).every((b, i) => b === PLAINTEXT[i]);
    expect(same).toBe(false);
  });
});

function ivOf6(): Uint8Array {
  const iv = new Uint8Array(16);
  iv[15] = 6;
  return iv;
}

describe('parseM3u8Playlist · mediaSequence 与 AES URI 绝对化', () => {
  it('解析 EXT-X-MEDIA-SEQUENCE，AES key 相对地址转绝对', async () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-MEDIA-SEQUENCE:15',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXTINF:4,',
      'seg0.ts',
      '#EXTINF:4,',
      'seg1.ts',
    ].join('\n');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(playlist, { status: 200 }))
    );

    const parsed = await parseM3u8Playlist('https://cdn.example.com/live/index.m3u8');
    expect(parsed.mediaSequence).toBe(15);
    expect(parsed.aesConf?.uri).toBe('https://cdn.example.com/live/key.bin');
    expect(parsed.segments).toHaveLength(2);
    expect(parsed.segments[0].url).toBe('https://cdn.example.com/live/seg0.ts');
  });

  it('缺省 MEDIA-SEQUENCE 时为 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('#EXTM3U\n#EXTINF:4,\nseg.ts', { status: 200 }))
    );
    const parsed = await parseM3u8Playlist('https://cdn.example.com/a.m3u8');
    expect(parsed.mediaSequence).toBe(0);
  });
});

const PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:6',
  '#EXT-X-PLAYLIST-TYPE:VOD',
  '#EXTINF:4,',
  's0.ts',
  '#EXTINF:4,',
  's1.ts',
  '#EXTINF:4,',
  's2.ts',
  '#EXT-X-ENDLIST',
].join('\n');

/** 极简 Cache Storage 替身：只实现 runDownloadJob 用到的 match/put/keys/delete */
function stubCaches(onPut?: () => Promise<void>) {
  const store = new Map<string, Response>();
  const cache = {
    match: async (req: Request) => {
      const hit = store.get(req.url);
      return hit?.clone();
    },
    put: async (req: Request, res: Response) => {
      if (onPut) {
        await onPut();
        return;
      }
      store.set(req.url, res.clone());
    },
    keys: async () => [...store.keys()].map((u) => new Request(u)),
    delete: async (req: Request) => store.delete(req.url),
  };
  vi.stubGlobal('caches', { open: async () => cache });
  return cache;
}

function jobOptions(overrides: Partial<DownloadJobOptions> = {}): DownloadJobOptions {
  return {
    taskId: 'task-1',
    url: 'https://cdn.example.com/index.m3u8',
    title: '测试剧集',
    format: 'TS',
    concurrency: 1,
    signal: new AbortController().signal,
    pause: new PauseResumeController(),
    onProgress: () => {},
    target: { kind: 'memory', write: async () => {}, close: async () => {}, abort: async () => {} },
    ...overrides,
  };
}

it.each([true, false])('decrypts original AES sequences after removing a middle ad (chunk cache %s)', async cached => {
  if (cached) stubCaches(); else vi.stubGlobal('caches', undefined);
  const playlist = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:40\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:10,\ns0.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:3,\n/ads/ad.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:10,\ns2.ts\n#EXT-X-ENDLIST';
  const iv0 = new Uint8Array(16); iv0[15] = 40;
  const iv2 = new Uint8Array(16); iv2[15] = 42;
  const first = await encryptForIv(PLAINTEXT, iv0), last = await encryptForIv(PLAINTEXT, iv2);
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('index.m3u8')) return new Response(playlist);
    if (url === '/api/playback/filter') return Response.json(applyAdFilter(analyzeAdPlaylist(playlist), 'https://cdn.example.com/index.m3u8'));
    if (url.endsWith('key.bin')) return new Response(KEY);
    if (url.endsWith('s0.ts')) return new Response(first);
    if (url.endsWith('s2.ts')) return new Response(last);
    throw new Error(`unexpected request ${url} ${init?.method || ''}`);
  });
  vi.stubGlobal('fetch', request);
  const chunks: Uint8Array[] = [];
  await runDownloadJob(jobOptions({ target: { kind: 'fs', write: async data => { chunks.push(data); }, close: async () => {}, abort: async () => {} } }));
  expect(chunks).toHaveLength(2); expect(chunks[0]).toEqual(PLAINTEXT); expect(chunks[1]).toEqual(PLAINTEXT);
  expect(request.mock.calls.filter(([u]) => String(u).includes('/ads/'))).toHaveLength(0);
});

it('does not reuse old numbered chunks when a changed rule shifts the playlist', async () => {
  stubCaches(); let changed = false;
  const playlist = () => '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\na.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:3,\n' + (changed ? '/ads/b.ts' : 'b.ts') + '\n#EXT-X-DISCONTINUITY\n#EXTINF:10,\nc.ts\n#EXT-X-ENDLIST';
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('index.m3u8')) return new Response(playlist());
    if (url === '/api/playback/filter') return Response.json(applyAdFilter(analyzeAdPlaylist(playlist()), 'https://cdn.example.com/index.m3u8'));
    return new Response(new Uint8Array([url.endsWith('a.ts') ? 1 : url.endsWith('b.ts') ? 2 : 3]));
  }));
  await runDownloadJob(jobOptions()); changed = true;
  const written: number[] = [];
  await runDownloadJob(jobOptions({ target: { kind: 'fs', write: async bytes => { written.push(...bytes); }, close: async () => {}, abort: async () => {} } }));
  expect(written).toEqual([1, 3]);
});

describe('runDownloadJob · 源站缺片与存储错误', () => {
  it('并发数大于分片数时只下载有效分片并完成文件', async () => {
    stubCaches();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('index.m3u8')) return new Response(PLAYLIST);
      await Promise.resolve();
      return new Response(new Uint8Array([0x47]));
    });
    vi.stubGlobal('fetch', fetchMock);
    const close = vi.fn(async () => {});
    const abort = vi.fn(async () => {});
    const write = vi.fn(async () => {});
    await runDownloadJob(jobOptions({ concurrency: 8, target: { kind: 'fs', write, close, abort } }));
    expect(fetchMock.mock.calls).toHaveLength(4);
    expect(write).toHaveBeenCalledTimes(3);
    expect(close).toHaveBeenCalledOnce();
    expect(abort).not.toHaveBeenCalled();
  });

  it('解析失败时关闭保存目标，保留原错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const abort = vi.fn(async () => { throw new Error('cleanup failed'); });
    await expect(runDownloadJob(jobOptions({ target: { kind: 'fs', write: async () => {}, close: async () => {}, abort } }))).rejects.toThrow(/无法直连/);
    expect(abort).toHaveBeenCalledOnce();
  });

  it('取消下载时清理保存目标', async () => {
    stubCaches();
    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(PLAYLIST)));
    const abort = vi.fn(async () => {});
    await runDownloadJob(jobOptions({ signal: controller.signal, target: { kind: 'fs', write: async () => {}, close: async () => {}, abort } }));
    expect(abort).toHaveBeenCalledOnce();
  });

  it('分片 404 视为确定性缺失：不重试、立即失败并提示换源', async () => {
    stubCaches();
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith('index.m3u8')) return new Response(PLAYLIST, { status: 200 });
        if (url.endsWith('s1.ts')) return new Response('', { status: 404 });
        return new Response(new Uint8Array([0x47, 0x40, 0x11, 0x10]), { status: 200 });
      })
    );

    const job = runDownloadJob(jobOptions());
    await expect(job).rejects.toThrow(/分片 2 源站缺失/);
    await expect(job).rejects.toThrow(/建议更换来源/);
    // 不重试：m3u8 一次 + s0 一次 + s1 一次（整集失败后 s2 不再请求）
    expect(calls.filter((u) => u.endsWith('.ts'))).toEqual([
      'https://cdn.example.com/s0.ts',
      'https://cdn.example.com/s1.ts',
    ]);
  });

  it('5xx 仍走退避重试，重试耗尽后才失败', async () => {
    stubCaches();
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('index.m3u8')) return new Response(PLAYLIST, { status: 200 });
      return new Response('', { status: 503 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const job = runDownloadJob(jobOptions());
    const assertion = expect(job).rejects.toThrow(/已重试 3 次/);
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    const segCalls = fetchMock.mock.calls.filter(([input]) => String(input).endsWith('.ts'));
    expect(segCalls).toHaveLength(3);
    vi.useRealTimers();
  });

  it('缓存写入失败（如配额不足）时给出可读提示', async () => {
    stubCaches(async () => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('index.m3u8')) return new Response(PLAYLIST, { status: 200 });
        return new Response(new Uint8Array([0x47]), { status: 200 });
      })
    );

    await expect(runDownloadJob(jobOptions())).rejects.toThrow(/存储空间可能不足/);
  });

  it('环境无 Cache Storage（HTTP 访问 / 老浏览器）：退化为串行边下边写而非直接失败', async () => {
    // 不提供 caches：等价于非安全上下文。旧行为是抛「不支持浏览器缓存」，
    // 现改为串行下载 + 立即写出（无断点、并发 1），功能仍可用
    vi.stubGlobal('caches', undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('index.m3u8')) return new Response(PLAYLIST, { status: 200 });
        return new Response(new Uint8Array([0x47]), { status: 200 });
      })
    );
    const written: number[] = [];
    const progress: DownloadProgress[] = [];

    await runDownloadJob(
      jobOptions({
        target: {
          kind: 'memory',
          write: async (d) => void written.push(d.byteLength),
          close: async () => {},
          abort: async () => {},
        },
        onProgress: (p) => progress.push(p),
      })
    );

    expect(written).toHaveLength(3);
    expect(progress.at(-1)?.status).toBe('done');
  });

  it('proxy 开启：m3u8 经 /api/proxy 拉取（直连被 CORS / 混合内容拦下时的兜底）', async () => {
    stubCaches();
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith('/api/proxy?')) return new Response(PLAYLIST, { status: 200 });
        return new Response(new Uint8Array([0x47]), { status: 200 });
      })
    );

    await runDownloadJob(jobOptions({ proxy: true }));

    expect(calls[0]).toBe(`/api/proxy?url=${encodeURIComponent('https://cdn.example.com/index.m3u8')}`);
    expect(calls).not.toContain('https://cdn.example.com/index.m3u8');
  });

  it('跨域或域名不可达导致的 Failed to fetch 翻译成「建议更换来源」', async () => {
    stubCaches();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    await expect(runDownloadJob(jobOptions())).rejects.toThrow(
      /无法直连该来源（跨域限制或域名不可达），建议更换来源/
    );
  });

  it('HTTPS 页面遇到 http 来源时提示混合内容被拦截', async () => {
    stubCaches();
    vi.stubGlobal('location', { protocol: 'https:' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    await expect(runDownloadJob(jobOptions({ url: 'http://cdn.example.com/index.m3u8' }))).rejects.toThrow(
      /混合内容被拦截/
    );
  });
});

it('reuses healthy encrypted cache entries and re-fetches only the truncated segment', async () => {
  const cache = stubCaches();
  const uri = 'https://cdn.example.com/';
  const playlist = PLAYLIST.replace('#EXTINF:4,', '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x01010101010101010101010101010101\n#EXTINF:4,');
  const good = await encryptForIv(PLAINTEXT, new Uint8Array(16).fill(1));
  for (let i = 0; i < 3; i++) await cache.put(new Request(`https://dl.libretv.local/task-1/${i + 1}`),
    new Response(i === 1 ? good.slice(0, 31) : good, { headers: { 'X-YYTV-Segment': encodeURIComponent(`${uri}s${i}.ts`) } }));
  const reads = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async url => {
    if (String(url).endsWith('index.m3u8')) return new Response(playlist);
    if (String(url).endsWith('key.bin')) return new Response(KEY);
    if (String(url).endsWith('s1.ts')) return new Response(good);
    throw new Error('healthy cache should be reused');
  });
  vi.stubGlobal('fetch', reads);
  const chunks: Uint8Array[] = [], progress: DownloadProgress[] = [];
  await runDownloadJob(jobOptions({ onProgress: p => progress.push(p), target: {
    kind: 'fs', write: async data => { chunks.push(data); }, close: async () => {}, abort: async () => {},
  } }));
  expect(reads.mock.calls.filter(([url]) => String(url).endsWith('.ts'))).toEqual([
    [uri + 's1.ts', expect.objectContaining({ cache: 'reload' })],
  ]);
  expect(chunks).toEqual([PLAINTEXT, PLAINTEXT, PLAINTEXT]);
  expect(progress.some(p => p.status === 'processing' && p.message === '正在补下分片 2')).toBe(true);
  expect(progress.at(-1)?.status).toBe('done');
});

it('validates newly downloaded encrypted bytes before counting them or saving their cache entry', async () => {
  const cache = stubCaches();
  const playlist = PLAYLIST.replace('#EXTINF:4,', '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x01010101010101010101010101010101\n#EXTINF:4,');
  const good = await encryptForIv(new Uint8Array(188 * 3), new Uint8Array(16).fill(1));
  let attempts = 0;
  const reads = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async url => {
    if (String(url).endsWith('index.m3u8')) return new Response(playlist);
    if (String(url).endsWith('key.bin')) return new Response(KEY);
    if (String(url).endsWith('s0.ts') && attempts++ === 0) {
      // HTTP 200 and block-aligned, but PKCS#7 padding is missing because the body stopped early.
      return new Response(good.slice(0, 16));
    }
    return new Response(good);
  });
  vi.stubGlobal('fetch', reads);
  const progress: DownloadProgress[] = [];
  const job = runDownloadJob(jobOptions({ onProgress: p => progress.push(p) }));
  await vi.waitFor(() => expect(attempts).toBe(1));
  expect(await cache.keys()).toHaveLength(0);
  expect(progress.at(-1)?.current).toBe(0);
  await job;
  expect(attempts).toBe(2);
  expect(reads.mock.calls.filter(([url]) => String(url).endsWith('s0.ts'))[1][1]).toMatchObject({ cache: 'reload' });
  expect(progress.at(-1)?.status).toBe('done');
});
