import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { probeBookSource, bookProbeError, pendingVerificationHealth } from './probe';
import { bookHealthLabel, bookHealthMessage, sourceFingerprint, currentSourceHealth, preferredBookSources } from './source-health';
import { BookVerificationRequired } from './verification';
import { libraryDB, importBookSources, saveSourceHealth, removeBookSources, saveLibraryBook } from './storage';
import { parseBookSources, publicBookUrl } from './sources';
import type { BookSourceHealth, LibraryBook } from './types';

const source = parseBookSources(JSON.stringify({ bookSourceName: '样例源', bookSourceUrl: 'https://books.example.com', searchUrl: '/search?key={{key}}', exploreUrl: '精选::/discover', ruleSearch: { bookList: '.book' }, ruleToc: { chapterList: '.chapters' }, ruleContent: { content: '#content' } })).sources[0];
const book: LibraryBook = { id: 'book-test', name: '测试书籍', author: '样例作者', intro: '这是用于检查元信息完整性的原创测试简介。', cover: 'https://books.example.com/cover.jpg', kind: '文学', wordCount: '', latestChapter: '第一章', sourceId: source.id, sourceName: source.bookSourceName, bookUrl: 'https://books.example.com/book/1' };
const engine = () => ({ prepare: vi.fn(async () => {}), categories: vi.fn(async () => [{ title: '精选', url: '/discover' }]), books: vi.fn(async () => [book]), detail: vi.fn(async () => book), chapters: vi.fn(async () => [{ title: '第一章', url: 'https://books.example.com/chapter/1', index: 0 }]), content: vi.fn(async () => '这是一段用于验证正文读取流程的原创文字，长度超过二十个字符。') });
const cover = async () => true;
beforeEach(async () => { await libraryDB.delete(); await libraryDB.open(); });
it('retains safe automatic failure reasons in fresh and repeated probe health without storing the image', async () => {
  const challenge = { id: 'challenge', sourceId: source.id, sourceName: source.bookSourceName, image: 'data:image/png;base64,private-image', expiresAt: Date.now() + 120000, automatic: { reason: 'rejected' as const, attempts: 2 } };
  const e = engine(); e.prepare.mockRejectedValue(new BookVerificationRequired(challenge));
  const health = await probeBookSource(source, AbortSignal.timeout(1000), '', e, cover), repeated = pendingVerificationHealth(source, challenge);
  for (const result of [health, repeated]) { expect(result.verification?.automatic).toEqual(challenge.automatic); expect(bookHealthMessage(result)).toContain('网站未接受自动识别结果'); expect(JSON.stringify(result)).not.toContain('private-image'); }
});
afterEach(async () => { vi.restoreAllMocks(); await libraryDB.delete(); });
it('marks a source ready only after metadata, cover, chapter and actual text all pass', async () => {
  const e = engine(), result = await probeBookSource(source, AbortSignal.timeout(3000), '测试', e, cover);
  expect(result.status).toBe('ready'); expect(result.metadata).toEqual({ author: true, cover: true, intro: true, coverReachable: true });
  expect(result.steps.map(s => s.stage)).toEqual(['prepare', 'search', 'detail', 'metadata', 'cover', 'chapters', 'content']);
  expect(e.chapters).toHaveBeenCalledWith(book, { firstOnly: true });
});
it('does not mistake a reachable site or empty search page for readable content', async () => {
  const e = engine(); e.books.mockResolvedValue([]);
  const result = await probeBookSource(source, AbortSignal.timeout(3000), '', e, cover);
  expect(result.status).toBe('empty'); expect(e.content).not.toHaveBeenCalled();
});
it('uses discovery as a fallback and records that search did not return samples', async () => {
  const e = engine(); e.books.mockResolvedValueOnce([]);
  const result = await probeBookSource(source, AbortSignal.timeout(3000), '', e, cover);
  expect(result.status).toBe('partial'); expect(result.steps.find(s => s.stage === 'search')?.status).toBe('empty');
  expect(result.steps.find(s => s.stage === 'content')?.status).toBe('ok');
});
it('preserves pending image verification and stops discovery instead of replacing the same CAPTCHA session', async () => {
  const e = engine(), expiresAt = Date.now() + 120000;
  e.books.mockRejectedValue(new BookVerificationRequired({ id: 'test', sourceId: source.id, sourceName: source.bookSourceName, image: 'data:image/png;base64,', expiresAt }));
  const result = await probeBookSource(source, AbortSignal.timeout(3000), '', e, cover);
  expect(result.status).toBe('access'); expect(result.verification).toEqual({ expiresAt }); expect(e.categories).not.toHaveBeenCalled();
  expect(bookHealthLabel(result)).toBe('待输入验证码'); expect(bookHealthLabel(result, expiresAt + 1)).toBe('需重新验证');
  expect(bookHealthMessage(result)).toContain('验证成功后自动重测'); expect(JSON.stringify(result)).not.toContain('base64');
});
it('does not count missing optional metadata as a source problem when content is readable', async () => {
  const e = engine(); e.detail.mockResolvedValue({ ...book, intro: '' });
  const result = await probeBookSource(source, AbortSignal.timeout(3000), '', e, cover);
  expect(result.steps.find(s => s.stage === 'metadata')).toMatchObject({ status: 'skipped', message: '可选资料未提供：简介，不影响阅读' }); expect(bookHealthLabel(result)).toBe('阅读正常');
  const old = { ...result, status: 'partial' as const, steps: result.steps.map(s => s.stage === 'metadata' ? { ...s, status: 'empty' as const, code: 'empty' as const } : s) };
  expect(currentSourceHealth(source, old)?.status).toBe('ready'); expect(old.status).toBe('partial');
});
it('distinguishes access challenges, rule incompatibility and network failures', async () => {
  for (const [message, expected] of [['HTTP 403', 'access'], ['书源脚本未能执行', 'failed'], ['尚不支持 WebView', 'incompatible'], ['fetch failed', 'failed']] as const) {
    const e = engine(); e.books.mockRejectedValue(new Error(message));
    expect((await probeBookSource(source, AbortSignal.timeout(3000), '', e, cover)).status).toBe(expected);
  }
  expect(bookProbeError(new Error('HTTP 429')).message).toContain('请求频率');
});
it('reports missing metadata and broken covers as partial rather than complete sources', async () => {
  const e = engine(); e.detail.mockResolvedValue({ ...book, intro: '' });
  expect((await probeBookSource(source, AbortSignal.timeout(3000), '', e, async () => false)).status).toBe('partial');
  const short = engine(); short.content.mockResolvedValue('短文');
  expect((await probeBookSource(source, AbortSignal.timeout(3000), '', short, cover)).status).not.toBe('ready');
  expect(bookProbeError(new Error('正文为空，可能需要登录或切换书源')).code).toBe('empty');
});
it('cancels a probe instead of replacing a previous completed result with failure', async () => {
  const controller = new AbortController(), e = engine(); e.books.mockImplementation(async () => { controller.abort(); throw controller.signal.reason; });
  await expect(probeBookSource(source, controller.signal, '', e, cover)).rejects.toThrow();
});
it('invalidates checks only when rules change, preserving enabled and priority choices on import', async () => {
  const result = await probeBookSource(source, AbortSignal.timeout(3000), '', engine(), cover);
  await importBookSources([{ ...source, enabled: false, preferred: true }]);
  expect(await saveSourceHealth(source, result)).toBe(true);
  expect(currentSourceHealth({ ...source, enabled: false, preferred: true }, result)).toBeDefined();
  await importBookSources([{ ...source, enabled: true, preferred: false, searchUrl: '/changed' }]);
  expect(await saveSourceHealth(source, { ...result, checkedAt: Date.now() + 1 })).toBe(false);
  const updated = await libraryDB.sources.get(source.id);
  expect(updated).toMatchObject({ enabled: false, preferred: true, searchUrl: '/changed' });
  expect(currentSourceHealth(updated!, result)).toBeUndefined();
});
it('keeps stable fingerprints independent of JSON property ordering and honors user priority', () => {
  const reordered = { ...source, ruleSearch: { name: '.title', bookList: '.book' } };
  expect(sourceFingerprint(reordered)).toBe(sourceFingerprint({ ...reordered, ruleSearch: { bookList: '.book', name: '.title' } }));
  expect(preferredBookSources([source, { ...source, id: 'second', preferred: true }])[0].id).toBe('second');
  expect(publicBookUrl('', source.bookSourceUrl)).toBe('');
});
it('upgrades existing library data without recreating sources, follows or reading position', async () => {
  await libraryDB.delete();
  const old = new Dexie('yytv-library'); old.version(1).stores({ sources: 'id, enabled', books: 'id, updatedAt, addedAt', preferences: 'id', chapters: 'url, sourceId, savedAt' });
  await old.open(); await old.table('sources').put(source); await old.table('books').put({ ...book, followed: true, addedAt: 1, updatedAt: 1, progress: { offset: .42 } }); old.close();
  await libraryDB.open(); expect(await libraryDB.sources.count()).toBe(1); expect(await libraryDB.sourceHealth.count()).toBe(0);
  expect((await libraryDB.books.get(book.id))?.progress?.offset).toBe(.42);
});
it('removes sources and their checks while preserving independent book follow and progress records', async () => {
  await importBookSources([source]); await saveLibraryBook(book, { followed: true });
  await libraryDB.sourceHealth.put({ sourceId: source.id, fingerprint: sourceFingerprint(source), status: 'failed', checkedAt: 1, ms: 1, steps: [] } as BookSourceHealth);
  await removeBookSources([source.id]); expect(await libraryDB.sources.count()).toBe(0); expect(await libraryDB.sourceHealth.count()).toBe(0); expect((await libraryDB.books.get(book.id))?.followed).toBe(true);
});
