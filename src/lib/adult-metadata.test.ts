import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, expect, it, vi } from 'vitest';
import { adultItemId, adultLibrary, adultMetadataBinding, adultMetadataReplacementJobs, canAutoBindAdultMetadata, filmTagLookupNumber, listAdultMetadataBindings, replaceAdultMetadata, saveAutoAdultMetadata, saveFilmTags } from './adult-library';
import { adultMetadataRequestFor, applyAdultMetadata, H_ANIME_METADATA_RULES, H_MOVIE_METADATA_RULES, needsAdultMetadata, type AdultMetadataCandidate, type AdultMetadataRecord } from './adult-metadata';
import { fuzzyAnimeTitleScore, metadataTitleKeys, pickAdultMetadata, pickAnimeMainTitle, titleVariants } from './adult-metadata-match';
import { movieNumber, movieTitleWithoutNumber } from './adult-movie-number';
import { lookupAdultMetadata, offlineAnimeEntry, parseFilmTitleResults, parseJav321Metadata } from './adult-metadata-providers';
import { fetchUpstream } from './fetch-utils';
import { adultContentMatcher } from './adult-content-filters';
import type { SearchResultItem } from './types';

vi.mock('./fetch-utils', async importOriginal => ({ ...await importOriginal<typeof import('./fetch-utils')>(), fetchUpstream: vi.fn() }));

const item: SearchResultItem = { name: '测试作品', vodId: '123', sourceKey: 'source', sourceName: '测试源', sourceUrl: 'https://example.test/api/', isAdult: true };
const match: AdultMetadataCandidate = { id: 'jav321:fixture', provider: 'jav321', title: '测试原作', number: 'XY-123', synopsis: '资料简介',
  date: '2025-02-02', cast: ['示例演员'], tags: ['幻想', '已屏蔽'], studio: '制作方', cover: 'https://example.test/poster.jpg' };
afterEach(async () => { await adultLibrary.delete(); });

it('normalizes film identifiers without folding edition suffixes or accepting ambiguous codes', () => {
  expect(movieNumber('【ＸＹ－００１２３】测试影片 [1080P]')).toBe('XY-123');
  expect(movieNumber('FC2 PPV 1234567')).toBe('FC2-PPV-1234567');
  expect(movieNumber('XY-123A')).toBe('XY-123A');
  expect(movieNumber('JUR-044-C 日文原名')).toBe('JUR-44');
  expect(movieNumber('XY-123 或 XY-456')).toBeUndefined();
  expect(movieNumber('HEVC 1080P')).toBeUndefined();
  expect(movieNumber('【字幕版】 １ＰＯＮＤＯ－０１２３２６＿００９ 日本語')).toBe('1PONDO-012326-009');
  expect(movieNumber('T2M_00123【1080P】 日文原名')).toBe('T2M-123');
  expect(movieNumber('【N0762】 日文原名')).toBe('N0762');
  expect(movieTitleWithoutNumber('［XY－00123A］ 日文原名 【1080P】', 'XY-123A')).toBe('日文原名');
  expect(movieTitleWithoutNumber('JUR－044－C 日文原名', 'JUR-44')).toBe('日文原名');
  expect(movieTitleWithoutNumber('FC2-PPV-1234567', 'FC2-PPV-1234567')).toBe('');
  expect(pickAdultMetadata([match], { title: '其他标题', number: 'XY-123A' })).toBeUndefined();
});

it('allows a single-character anime typo for long titles while keeping season and volume boundaries', () => {
  const score = (a: string, b: string) => fuzzyAnimeTitleScore(metadataTitleKeys(a), metadataTitleKeys(b));
  expect(score('银河铁道远行的旅人', '銀河鐵道遠行的旅入')).toBe(2);
  expect(score('银河铁道远行的旅人', '銀河鐵道遠行的旅人 後篇')).toBe(1);
  expect(score('银河铁道远行的旅人 第1季', '銀河鐵道遠行的旅人 第2季')).toBe(0);
  expect(score('银河铁道', '銀河鐵道遠行的旅人')).toBe(1);
  expect(score('短作品', '短作晶')).toBe(0);
});

it('matches a title-only anime after script conversion and keeps sequel and cut qualifiers', () => {
  const anime: AdultMetadataCandidate = { id: 'anime-offline:1', provider: 'anime-offline', title: '学園の物語', aliases: ['學園物語'], episodes: 2 };
  expect(titleVariants('学园物语')).toContain('學園物語');
  expect(metadataTitleKeys('学园物语').some(key => metadataTitleKeys('学園物語').includes(key))).toBe(true);
  expect(pickAdultMetadata([anime], { title: '学园物语' })).toEqual(anime);
  expect(pickAdultMetadata([anime], { title: '学园物语 第二季' })).toBeUndefined();
  expect(pickAdultMetadata([anime], { title: '学园物语', episodes: 3 })).toBeUndefined();
  expect(pickAdultMetadata([{ ...anime, year: '2001' }, { ...anime, id: 'other', year: '2002' }], { title: '学园物语' })).toBeUndefined();
  expect(pickAdultMetadata([{ ...anime, year: '2001' }, { ...anime, id: 'other', year: '2002' }], { title: '学园物语', year: '2001' })?.id).toBe(anime.id);
});

it('adds missing anime presentation fields and prefers verified tags in H filters', () => {
  const original = { ...item, desc: '源里的简介', cmsMetadata: { catalogNumber: 'XY-123', productionCompany: '源制作方', tags: ['幻想', '剧情'] } };
  expect(needsAdultMetadata('anime', original)).toBe(true);
  const supplemented = applyAdultMetadata(original, { ...match, provider: 'anime-offline' });
  expect(supplemented).toMatchObject({
    ...item, desc: original.desc, pic: match.cover, actor: '示例演员',
    cmsMetadata: { productionCompany: '源制作方', tags: ['幻想', '已屏蔽'] },
  });
  expect(adultContentMatcher({ keywords: [], tags: ['已屏蔽'] })(supplemented)).toBe(true);
  expect(adultContentMatcher({ keywords: [], tags: ['剧情'] })(supplemented)).toBe(false);
});

it('prefers verified film identity fields and preserves the source item and missing-value fallbacks', () => {
  const original = { ...item, name: 'XY-123 片源标题', year: '2026', actor: '片源演员', pic: 'https://example.test/source.jpg',
    desc: '片源简介', cmsMetadata: { releaseDate: '2026-07-01', duration: '75 分钟', productionCompany: '制作方', tags: ['片源标签'] } };
  expect(needsAdultMetadata('movie', original)).toBe(true);
  expect(applyAdultMetadata(original, match)).toMatchObject({ vodId: original.vodId, sourceKey: original.sourceKey,
    name: '测试原作', year: '2025', actor: '示例演员', pic: original.pic, desc: original.desc,
    cmsMetadata: { releaseDate: '2025-02-02', duration: '75 分钟', tags: ['幻想', '已屏蔽'] } });
  expect(applyAdultMetadata(original, { ...match, tags: [], cast: [], date: undefined })).toMatchObject({
    year: '2026', actor: '片源演员', cmsMetadata: { releaseDate: '2026-07-01', tags: ['片源标签'] } });
  expect(original.name).toBe('XY-123 片源标题');
  expect(original.year).toBe('2026');
});

it('validates film identifiers from response content before adopting fields', () => {
  const fixture = '<div class="panel"><h3>测试影片 <small>xy-123 示例演员</small></h3><div class="panel-body">' +
    '<div class="row"><div class="col-md-3"><img src="https://example.test/ps.jpg"></div>' +
    '<div class="col-md-9"><b>品番</b>: xy-123<br><b>配信開始日</b>: 2025-02-02<br>' +
    '<b>メーカー</b>: <a>制作方</a><br><b>収録時間</b>: 90 分鐘<br>' +
    '<a href="/star/1">示例演员</a><a href="/genre/1">幻想</a></div><div class="col-md-12"><p>资料简介</p></div></div></div></div>';
  expect(parseJav321Metadata(fixture, 'xy00123')).toMatchObject({ ...match, id: 'jav321:xy00123', title: '测试影片',
    duration: '90 分钟', cover: 'https://example.test/pl.jpg', tags: ['幻想'] });
  expect(parseJav321Metadata(fixture, 'xy00124')).toBeUndefined();
  expect(parseJav321Metadata('<h3>测试空壳</h3>', 'xy00123')).toBeUndefined();
});

it('discovers release identifiers by film title without reading navigation links', () => {
  const card = '<a class="box" href="/v/sample"><div class="video-title"><strong>XY-123</strong> 学園物語</div>' +
    '<div class="meta">2025-02-02</div></a>';
  expect(parseFilmTitleResults('<a class="box" href="/search">Ignored</a>' + card + card)).toEqual([
    { number: 'XY-123', title: '学園物語', date: '2025-02-02' },
  ]);
});

it('checks the original title in the film detail before binding a search result with a longer label', async () => {
  const search = '<a class="box" href="/v/match"><div class="video-title"><strong>XY-678</strong> 銀河鐵道旅人の物語 — 配信版</div>' +
    '<div class="meta">2025-02-02</div></a>';
  const detail = '<div class="panel"><h3>銀河鐵道旅人の物語 <small>xy-678</small></h3><div class="col-md-9">' +
    '<b>品番</b>: XY-678<br><b>配信開始日</b>: 2025-02-02<br><b>メーカー</b>: <a>制作方</a></div></div>';
  let usedTitleSearch = false;
  vi.mocked(fetchUpstream).mockImplementation(async (url, options) => {
    if (url.startsWith('https://javdb.com/search?')) {
      usedTitleSearch = true;
      return new Response(search);
    }
    return new Response(usedTitleSearch && String(options?.body) === 'sn=XY-678' ? detail : '');
  });
  const result = await lookupAdultMetadata({ section: 'movie', mode: 'auto', title: '银河铁道旅人の物语',
    alias: '銀河鐵道旅人の物語', number: 'XY-678', year: '2025' }, AbortSignal.timeout(9000));
  expect(result.matched).toMatchObject({ number: 'XY-678', title: '銀河鐵道旅人の物語', studio: '制作方' });
  expect(usedTitleSearch).toBe(true);
});

it('skips automatic film lookup without a catalog number and preserves anime eligibility', async () => {
  vi.mocked(fetchUpstream).mockClear();
  expect(needsAdultMetadata('movie', item)).toBe(false);
  expect(needsAdultMetadata('anime', item)).toBe(true);
  expect(needsAdultMetadata('movie', { ...item, cmsMetadata: { alternateTitle: 'JUR-044-C 日文片名' } })).toBe(true);
  expect(await lookupAdultMetadata({ section: 'movie', mode: 'auto', title: '只有片名', number: '' },
    AbortSignal.timeout(5000))).toEqual({ candidates: [] });
  expect(fetchUpstream).not.toHaveBeenCalled();
});

it('extracts an embedded film number before issuing an upstream search', async () => {
  vi.mocked(fetchUpstream).mockClear();
  const detail = '<div class="panel"><h3>全新原片名</h3><div class="col-md-9"><b>品番</b>: ZX-306<br></div></div>';
  vi.mocked(fetchUpstream).mockImplementation(async (_url, options) => new Response(String(options?.body) === 'sn=ZX-306' ? detail : ''));
  expect(await lookupAdultMetadata({ section: 'movie', mode: 'auto', title: '［ZX—00306］ 全新原片名 [720P]' },
    AbortSignal.timeout(9000))).toMatchObject({ matched: { number: 'ZX-306', title: '全新原片名' } });
  expect(vi.mocked(fetchUpstream).mock.calls.map(([url, options]) => [url, String(options?.body)])).toEqual([
    ['https://www.jav321.com/search', 'sn=ZX-306'],
  ]);
});

it('uses the original number and exact title when a source supplies a different upload year', async () => {
  vi.mocked(fetchUpstream).mockClear();
  const detail = '<div class="panel"><h3>作品原名</h3><div class="col-md-9"><b>品番</b>: JUR-044<br>' +
    '<b>配信開始日</b>: 2025-04-18<br><b>出演者</b>: 示例演员</div></div>';
  vi.mocked(fetchUpstream).mockImplementation(async (_url, options) => new Response(String(options?.body) === 'sn=JUR-044' ? detail : ''));
  expect(await lookupAdultMetadata({ section: 'movie', mode: 'auto', title: 'JUR-044-C 作品原名', number: 'JUR-044-C', year: '2026' },
    AbortSignal.timeout(9000))).toMatchObject({ matched: { number: 'JUR-44', title: '作品原名', cast: ['示例演员'], date: '2025-04-18' } });
  expect(vi.mocked(fetchUpstream).mock.calls.map(([, options]) => String(options?.body))).toEqual(['sn=JUR-044']);
  const candidate = parseJav321Metadata(detail)!;
  expect(pickAdultMetadata([candidate], { title: '其他作品', number: 'JUR-44', year: '2026' })).toBeUndefined();
  expect(pickAdultMetadata([candidate], { title: '作品原名', number: 'JUR-45', year: '2026' })).toBeUndefined();
});

it('omits an unverified film year and checks the detail by its verified number after a search timeout', async () => {
  const source = { ...item, name: 'XY-507 译名', year: '2026', cmsMetadata: { releaseDate: '2026-12-03', updatedDate: '2026-12-03' } };
  expect(adultMetadataRequestFor('movie', source)).toMatchObject({ number: 'XY-507', year: undefined });
  expect(adultMetadataRequestFor('movie', { ...source, cmsMetadata: { ...source.cmsMetadata, updatedDate: '2026-12-04' } })).toMatchObject({ year: '2026' });
  expect(adultMetadataRequestFor('anime', source)).toMatchObject({ year: '2026' });
  const detail = '<div class="panel"><h3>原片名</h3><div class="col-md-9"><b>品番</b>: XY-507<br>' +
    '<b>配信開始日</b>: 2025-04-18</div></div>';
  vi.mocked(fetchUpstream).mockClear();
  vi.mocked(fetchUpstream).mockImplementation(async url => {
    if (url.endsWith('/search')) throw new DOMException('timeout', 'TimeoutError');
    return new Response(url.endsWith('/video/xy00507') ? detail : '');
  });
  const result = await lookupAdultMetadata(adultMetadataRequestFor('movie', source), AbortSignal.timeout(5000));
  expect(result.matched).toMatchObject({ number: 'XY-507', date: '2025-04-18' });
  expect(vi.mocked(fetchUpstream).mock.calls.map(([url]) => url)).toEqual([
    'https://www.jav321.com/search', 'https://www.jav321.com/video/xy00507',
  ]);
});

it('recognizes a known trailing cast name only when the film numbers match', () => {
  const title = '銀河鐵道終點站的旅行';
  const candidate = { ...match, year: '2025', title: title + ' 示例演员' };
  const target = { title, number: 'XY-123', year: '2026' };
  expect(pickAdultMetadata([candidate], target)).toEqual(candidate);
  expect(pickAdultMetadata([{ ...candidate, title: title + ' 第二部' }], target)).toBeUndefined();
  expect(pickAdultMetadata([{ ...candidate, cast: ['不相关演员'] }], target)).toBeUndefined();
  expect(pickAdultMetadata([candidate], { ...target, number: 'XY-124' })).toBeUndefined();
  expect(pickAdultMetadata([{ ...candidate, title: `${title} AV DEBUT 示例演员` }], target)).toBeDefined();
  expect(pickAdultMetadata([{ ...candidate, title: `${title} AV DEBUT 第二部` }], target)).toBeUndefined();
});

it('matches a unique shared Latin anime title across localized subtitles only with corroborating edition and year', () => {
  const row = { title: 'Silver x Meadow: The Animation', tags: ['hentai'], animeSeason: { year: 2026 }, episodes: 2,
    sources: ['https://myanimelist.net/anime/351'] };
  const original = offlineAnimeEntry(row)!;
  const target = { title: 'Silver×Meadow～银色草原～', year: '2026', episodes: 2 };
  expect(pickAnimeMainTitle([original], target)).toEqual(original);
  expect(pickAnimeMainTitle([original], { ...target, year: undefined })).toBeUndefined();
  expect(pickAnimeMainTitle([original], { ...target, year: '2025' })).toBeUndefined();
  expect(pickAnimeMainTitle([original], { ...target, episodes: 1 })).toBeUndefined();
  expect(pickAnimeMainTitle([original], { ...target, title: `${target.title} 第二季` })).toBeUndefined();
  const second = offlineAnimeEntry({ ...row, title: 'Silver x Meadow: Additional Stories', sources: ['https://myanimelist.net/anime/352'] })!;
  expect(pickAnimeMainTitle([original, second], target)).toBeUndefined();
});

it('learns precise titles and aliases from the public anime index', () => {
  const sample = { title: '学園の物語', synonyms: ['學園物語'], tags: ['hentai', 'fantasy'],
    sources: ['https://myanimelist.net/anime/123'], episodes: 2, studios: ['示例动画社'], animeSeason: { year: 2025 },
    duration: { value: 1200, unit: 'SECONDS' }, picture: 'https://example.test/poster.jpg' };
  const metadata = offlineAnimeEntry(sample);
  expect(metadata?.candidate).toMatchObject({ id: 'anime-offline:mal-123', aliases: ['學園物語'], episodes: 2,
    studio: '示例动画社', year: '2025', duration: '约 20 分钟 / 集' });
  expect(offlineAnimeEntry({ ...sample, tags: ['mainly adult cast'] })).toBeUndefined();
});

it('preserves v1 data and prevents auto results from overwriting manual bindings or unlinks', async () => {
  const legacy = new Dexie('yytv-h-library');
  legacy.version(1).stores({ favorites: 'id, addedAt', history: 'id, watchedAt' });
  const id = adultItemId('movie', item);
  await legacy.table('favorites').put({ id, section: 'movie', item, addedAt: 1 });
  legacy.close();
  await adultLibrary.open();
  expect(await adultLibrary.favorites.get(id)).toMatchObject({ item });
  expect(adultItemId('movie', { ...item, sourceKey: 'renamed', sourceUrl: 'https://example.test/api' })).toBe(id);
  expect(adultItemId('anime', item)).not.toBe(id);
  const manual: AdultMetadataRecord = { id, state: 'bound', match, method: 'manual' };
  await adultLibrary.metadata.put(manual);
  await saveAutoAdultMetadata('movie', { id, state: 'bound', method: 'auto', match: { ...match, id: 'wrong' } });
  adultLibrary.close();
  await adultLibrary.open();
  expect(await adultLibrary.metadata.get(id)).toEqual(manual);
  await adultLibrary.metadata.put({ id, state: 'unbound' });
  await saveAutoAdultMetadata('movie', { id, state: 'bound', method: 'auto', match });
  expect(await adultLibrary.metadata.get(id)).toEqual({ id, state: 'unbound' });
  const legacyMiss: AdultMetadataRecord = { id, state: 'pending', retryAt: Date.now() + 60_000, reason: 'unmatched' };
  await adultLibrary.metadata.put(legacyMiss);
  expect(canAutoBindAdultMetadata('anime', legacyMiss, Date.now())).toBe(true);
  expect(canAutoBindAdultMetadata('anime', { ...legacyMiss, animeRules: H_ANIME_METADATA_RULES }, Date.now())).toBe(false);
  await saveAutoAdultMetadata('movie', legacyMiss);
  const newMiss = await adultLibrary.metadata.get(id);
  expect(newMiss).toMatchObject({ state: 'pending', movieRules: H_MOVIE_METADATA_RULES });
  expect(canAutoBindAdultMetadata('movie', newMiss, Date.now())).toBe(false);
  expect(canAutoBindAdultMetadata('movie', newMiss, Date.now() + 86_400_000)).toBe(false);
  const transient: AdultMetadataRecord = { id, state: 'pending', retryAt: 100, reason: 'unavailable' };
  expect(canAutoBindAdultMetadata('movie', transient, 99)).toBe(false);
  expect(canAutoBindAdultMetadata('movie', transient, 100)).toBe(true);
  await adultLibrary.metadata.put(transient);
  await saveAutoAdultMetadata('movie', { id, state: 'pending', reason: 'failed' });
  const failed = await adultLibrary.metadata.get(id);
  expect(failed).toMatchObject({ state: 'pending', reason: 'failed' });
  expect(canAutoBindAdultMetadata('movie', failed, Date.now() + 86_400_000)).toBe(false);
});

it('reopens saved movie and anime bindings without source settings or a database upgrade', async () => {
  await adultLibrary.open();
  const legacy = { ...item, vodId: 'legacy' };
  const legacyBinding: AdultMetadataRecord = { id: adultItemId('movie', legacy), state: 'bound', method: 'auto', match };
  await adultLibrary.metadata.bulkPut([
    legacyBinding,
    { id: adultItemId('movie', { ...item, vodId: 'unbound' }), state: 'unbound' },
  ]);
  await saveAutoAdultMetadata('movie', adultMetadataBinding('movie', item, match, 'auto'));
  const anime = { ...match, provider: 'anime-offline' as const, id: 'anime-offline:legacy' };
  await adultLibrary.metadata.put(adultMetadataBinding('anime', item, anime, 'manual'));
  adultLibrary.close();
  await adultLibrary.open();
  const movies = await listAdultMetadataBindings('movie');
  expect(movies).toHaveLength(2);
  expect(movies.find(record => record.item.vodId === item.vodId)?.item).toEqual(item);
  expect(movies.find(record => record.item.vodId === legacy.vodId)?.item).toMatchObject({ name: match.title, sourceUrl: 'https://example.test/api', hSection: 'movie' });
  expect(await listAdultMetadataBindings('anime')).toMatchObject([{ match: anime, item }]);
});

it('fills only tags from one JavDB detail with the exact film number', async () => {
  const card = (number: string, href: string) => `<a class="box" href="${href}"><div class="video-title"><strong>${number}</strong> 样例</div></a>`;
  const detail = (number: string) => `<div class="panel-block"><strong>番號:</strong><div class="value">${number}</div></div>
    <div class="panel-block"><strong>類別:</strong><div class="value"><a>奇幻</a><a>悬疑</a>
      <a href="/tags?c3=3&c10=1">Glasses</a></div></div>`;
  const fixture = new Map([
    ['QX-011', card('QX-011A', '/v/editionA') + card('QX-011', '/v/exact01')],
    ['QX-012', card('QX-012', '/v/mismatch')],
    ['QX-013', card('QX-013', '/v/first01') + card('QX-013', '/v/second1')],
  ]);
  const paths: string[] = [];
  vi.mocked(fetchUpstream).mockImplementation(async url => {
    const parsed = new URL(url);
    paths.push(parsed.pathname);
    if (parsed.pathname === '/search') return new Response('<div class="movie-list">' + fixture.get(parsed.searchParams.get('q')!) + '</div>');
    return new Response(detail(parsed.pathname === '/v/exact01' ? 'QX-11' : 'QX-012A'));
  });
  const find = (number: string) => lookupAdultMetadata({ section: 'movie', mode: 'tags', number }, AbortSignal.timeout(8000));
  const verified = { candidates: [], tags: ['奇幻', '悬疑', '眼镜'], javDbTagKeys: ['censored:c3:3'] };
  expect(await find('QX-11')).toEqual(verified);
  expect(await find('QX-11')).toEqual(verified);
  expect(await find('QX-12')).toEqual({ candidates: [], tags: [] });
  expect(await find('QX-13')).toEqual({ candidates: [], tags: [] });
  expect(paths).toEqual(['/search', '/v/exact01', '/search', '/v/mismatch', '/search']);
  const original = vi.mocked(fetchUpstream).getMockImplementation()!;
  vi.mocked(fetchUpstream).mockImplementation(async (url, options) => {
    const response = await original(url, options);
    return new Response('<h2 class="title"><strong class="current-title">核对过的影片标题</strong></h2>' + await response.text());
  });
  expect(await lookupAdultMetadata({ section: 'movie', mode: 'replace', provider: 'javdb', number: 'QX-11' },
    AbortSignal.timeout(5500))).toMatchObject({ matched: { title: '核对过的影片标题',
    provider: 'javdb', number: 'QX-11', tags: ['奇幻', '悬疑', '眼镜'] } });
}, 9000);

it('replaces only the batch source, preserving mirrors and rejecting changed bindings', async () => {
  await adultLibrary.open();
  const first = adultMetadataBinding('movie', item, match, 'manual');
  const mirror = adultMetadataBinding('movie', { ...item, sourceUrl: 'https://mirror.example' }, match, 'auto');
  const other = adultMetadataBinding('movie', { ...item, vodId: 'other' }, { ...match, provider: 'javdb' }, 'auto');
  await adultLibrary.metadata.bulkPut([first, mirror, other]);
  const jobs = adultMetadataReplacementJobs('movie', [first, mirror, other], 'jav321', 'javdb');
  expect(jobs).toHaveLength(1);
  expect(jobs[0].rows).toEqual([first, mirror]);
  const updated = { ...match, id: 'javdb:chosen', provider: 'javdb' as const, tags: ['奇幻'] };
  expect(await replaceAdultMetadata(jobs[0], { ...updated, number: 'XY-124' })).toBe(false);
  await adultLibrary.metadata.put({ id: mirror.id, state: 'unbound' });
  expect(await replaceAdultMetadata(jobs[0], updated)).toBe(true);
  expect(await adultLibrary.metadata.get(first.id)).toMatchObject({ item, method: 'manual', match: updated });
  expect(await adultLibrary.metadata.get(mirror.id)).toEqual({ id: mirror.id, state: 'unbound' });
  expect(await adultLibrary.metadata.get(other.id)).toEqual(other);
});

it('updates only matching bindings and keeps a negative or deferred tag lookup on the bound row', async () => {
  await adultLibrary.open();
  const source = { ...item, pic: 'https://example.test/source.jpg', cmsMetadata: { tags: ['片源标签'] } };
  const original = adultMetadataBinding('movie', source, { ...match, tags: [] }, 'manual');
  const mirror = adultMetadataBinding('movie', { ...source, sourceUrl: 'https://example.net' }, { ...match, tags: [] }, 'auto');
  const replaced = adultMetadataBinding('movie', { ...source, vodId: '124' }, { ...match, tags: [] }, 'auto');
  await adultLibrary.metadata.bulkPut([original, mirror, replaced]);
  const edited = { ...replaced, updatedAt: replaced.updatedAt + 1 };
  await adultLibrary.metadata.put(edited);
  await saveFilmTags([original, mirror, replaced], 'XY-123', ['巨乳', '巨乳'], Date.now(), ['censored:c4:17']);
  for (const row of [original, mirror]) {
    expect(await adultLibrary.metadata.get(row.id)).toEqual({
      ...row, match: { ...row.match, tags: ['巨乳'], tagSource: 'JavDB', javDbTagKeys: ['censored:c4:17'] }, tagLookup: { checked: true },
    });
  }
  expect(await adultLibrary.metadata.get(replaced.id)).toEqual(edited);

  const now = Date.now();
  await saveFilmTags([edited], 'XY-123', null, now);
  const deferred = await adultLibrary.metadata.get(edited.id);
  if (deferred?.state !== 'bound') throw new Error('绑定丢失');
  expect(filmTagLookupNumber(deferred, now)).toBeUndefined();
  expect(filmTagLookupNumber(deferred, now + 60 * 60_000)).toBe('XY-123');
  await saveFilmTags([deferred], 'XY-123', [], now + 60 * 60_000);
  const checked = await adultLibrary.metadata.get(edited.id);
  if (checked?.state !== 'bound') throw new Error('绑定丢失');
  expect(checked.tagLookup).toEqual({ checked: true });
  expect(filmTagLookupNumber(checked, now + 2 * 60 * 60_000)).toBeUndefined();
});

it('backs off after JavDB rejects a request rather than treating it as an empty result', async () => {
  const upstream = vi.mocked(fetchUpstream);
  upstream.mockClear().mockResolvedValue(new Response('Forbidden', { status: 403 }));
  const query = (number: string) => lookupAdultMetadata({ section: 'movie', mode: 'tags', number }, AbortSignal.timeout(6500));
  await expect(query('QX-95')).rejects.toThrow('HTTP 403');
  await expect(query('QX-96')).rejects.toThrow('JavDB 暂不可用');
  expect(upstream).toHaveBeenCalledTimes(1);
});
