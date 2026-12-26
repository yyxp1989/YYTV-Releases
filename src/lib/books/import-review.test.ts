import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bookImportIssueMessage, bookImportReason, defaultBookImportDestination, groupBookImportIssues, submitBookImportChoices } from './import-review';
import { autoImportBookSubscription, type BookImportIssue, type BookSubscriptionImportResult } from './subscription-import';
import { libraryDB, importBookSources, importBookSubscription, removeBookSubscription, removeBookSources, exportLibrary, importLibrary } from './storage';
import { parseBookSources, readLibraryBackup } from './sources';
import { sourceFingerprint } from './source-health';
import { bookGroupSources, INDIVIDUAL_BOOK_GROUP } from './source-groups';
import { bookProbeError } from './probe';
import type { BookProbeCode } from './types';

const source = (name: string) => parseBookSources(JSON.stringify({ bookSourceName: name, bookSourceUrl: `https://${name}.example.com`, ruleSearch: { bookList: '.book' } })).sources[0];
const a = source('alpha'), b = source('beta'), c = source('gamma');
const issue = (s = a, code: BookProbeCode = 'network', message = '连接失败', existing = false): BookImportIssue => ({ source: s, existing, health: { sourceId: s.id, fingerprint: sourceFingerprint(s), status: 'failed', checkedAt: Date.now(), ms: 10, steps: [{ stage: 'search', status: 'error', code, message, ms: 10 }] } });
const result = (groupId: string, issues: BookImportIssue[]): BookSubscriptionImportResult => ({ groupId, name: '我的订阅', imported: 0, duplicates: 0, reused: 0, issues });
const group = () => importBookSubscription([], { name: '我的订阅' }, true);
beforeEach(async () => { await libraryDB.delete(); await libraryDB.open(); });
afterEach(async () => { vi.restoreAllMocks(); await libraryDB.delete(); });
it('groups explicit login, timeouts, access restrictions and parsing failures without calling every 403 a cookie issue', () => {
  const login = issue(a, 'login', '来源要求登录或有效的 Cookie'), timeout = issue(b, 'timeout', '请求超时'), forbidden = issue(c, 'challenge', '来源要求登录、验证或限制了访问');
  expect(bookImportReason(login)).toBe('login'); expect(bookImportReason(timeout)).toBe('timeout'); expect(bookImportReason(forbidden)).toBe('access');
  expect(bookImportReason(issue(a, 'tls', '证书异常'))).toBe('network');
  expect(bookImportReason(issue(a, 'empty', '未解析到阅读样本，可能需要登录'))).toBe('empty');
  expect(bookImportReason({ ...login, conflict: true })).toBe('changed');
  expect(groupBookImportIssues([timeout, login, forbidden]).map(g => [g.reason, g.issues.length])).toEqual([['login', 1], ['access', 1], ['timeout', 1]]);
  expect(defaultBookImportDestination(login)).toBe('subscription'); expect(defaultBookImportDestination(timeout)).toBe('individual');
  const multiple = { ...forbidden, health: { ...forbidden.health, steps: [{ stage: 'search' as const, status: 'error' as const, code: 'unsupported' as const, ms: 1, message: '搜索规则不兼容' }, { stage: 'explore' as const, status: 'error' as const, code: 'challenge' as const, ms: 1, message: 'HTTP 403 拒绝访问' }] } };
  expect(bookImportReason(multiple)).toBe('access'); expect(bookImportIssueMessage(multiple)).toBe('HTTP 403 拒绝访问');
});
it('preserves distinct diagnostic codes for login, captcha, rate limits, TLS and DNS', () => {
  expect(bookProbeError(new Error('HTTP 401')).code).toBe('login');
  expect(bookProbeError(new Error('需要登录后重试')).code).toBe('login');
  expect(bookProbeError(new Error('HTTP 403')).code).toBe('challenge');
  expect(bookProbeError(new Error('captcha verification')).code).toBe('verification');
  expect(bookProbeError(new Error('HTTP 429')).code).toBe('rate_limit');
  expect(bookProbeError(new Error('fetch failed', { cause: new Error('certificate expired') })).code).toBe('tls');
  expect(bookProbeError(new Error('ENOTFOUND books.example.com')).code).toBe('dns');
});
it('submits mixed destinations once, retaining failure status and leaving unchecked sources untouched', async () => {
  const id = await group(), review = result(id, [issue(a, 'login'), issue(b, 'timeout'), issue(c)]);
  expect(await submitBookImportChoices(review, { [a.id]: 'subscription', [b.id]: 'individual' })).toEqual({ subscription: 1, individual: 1 });
  const groups = await libraryDB.sourceGroups.toArray(), sources = await libraryDB.sources.toArray();
  expect(bookGroupSources(sources, groups, id).map(s => s.id)).toEqual([a.id]);
  expect(bookGroupSources(sources, groups, INDIVIDUAL_BOOK_GROUP).map(s => s.id)).toEqual([b.id]);
  expect(await libraryDB.sources.get(c.id)).toBeUndefined();
  expect(sources.every(s => !s.enabled)).toBe(true);
  expect((await libraryDB.sourceHealth.get(a.id))?.status).toBe('failed');
  expect((await libraryDB.sourceGroups.get(id))?.acceptedSourceIds).toEqual([a.id]);
});
it('keeps the users working rules, priority and enablement when retaining a failed replacement', async () => {
  await importBookSources([{ ...a, enabled: true, preferred: true }]); const id = await group();
  const replacement = { ...a, ruleSearch: { bookList: '.broken' } };
  await submitBookImportChoices(result(id, [issue(replacement, 'login', '需要登录', true)]), { [a.id]: 'subscription' });
  expect(await libraryDB.sources.get(a.id)).toMatchObject({ enabled: true, preferred: true, ruleSearch: { bookList: '.book' } });
  expect(await libraryDB.sourceHealth.get(a.id)).toBeUndefined();
});
it('rolls back every destination if the subscription has disappeared', async () => {
  const id = await group(); await removeBookSubscription(id);
  await expect(submitBookImportChoices(result(id, [issue(a), issue(b)]), { [a.id]: 'subscription', [b.id]: 'individual' })).rejects.toThrow('已移除');
  expect(await libraryDB.sources.count()).toBe(0); expect(await libraryDB.sourceHealth.count()).toBe(0);
});
it('does not resurrect sources removed while the review dialog was open', async () => {
  const id = await group(); await importBookSources([a]); await removeBookSources([a.id]);
  await expect(submitBookImportChoices(result(id, [issue(a, 'network', '连接失败', true), issue(b)]), { [b.id]: 'individual', [a.id]: 'subscription' })).rejects.toThrow('已被移除');
  expect(await libraryDB.sources.count()).toBe(0);
});
it('rejects unknown or conflicting selections without writing source rows', async () => {
  const id = await group();
  await expect(submitBookImportChoices(result(id, [issue(a)]), { unknown: 'individual' })).rejects.toThrow('已变化');
  await expect(submitBookImportChoices(result(id, [{ ...issue(a), conflict: true }]), { [a.id]: 'subscription' })).rejects.toThrow('已变化');
  expect(await libraryDB.sources.count()).toBe(0);
});
it('rolls back both source rows and membership on a write failure during submission', async () => {
  const id = await group(); vi.spyOn(libraryDB.sourceGroups, 'update').mockRejectedValueOnce(new Error('disk unavailable'));
  await expect(submitBookImportChoices(result(id, [issue(a), issue(b)]), { [a.id]: 'subscription', [b.id]: 'individual' })).rejects.toThrow('disk unavailable');
  expect(await libraryDB.sources.count()).toBe(0); expect(await libraryDB.sourceHealth.count()).toBe(0);
  expect((await libraryDB.sourceGroups.get(id))?.sourceIds).toEqual([]);
});
it('persists explicit subscription retention across failed rechecks and backups, and removes it on a manual move', async () => {
  const id = await group(), review = result(id, [issue(a, 'login')]); await submitBookImportChoices(review, { [a.id]: 'subscription' });
  await autoImportBookSubscription([a], { id, name: '我的订阅' }, { signal: AbortSignal.timeout(5000), probe: async () => issue(a, 'login').health });
  expect((await libraryDB.sourceGroups.get(id))?.excludedSourceIds).toEqual([]);
  const backup = readLibraryBackup(JSON.parse(JSON.stringify(await exportLibrary())));
  await libraryDB.delete(); await libraryDB.open(); await importLibrary(backup);
  expect((await libraryDB.sourceGroups.get(id))?.acceptedSourceIds).toEqual([a.id]);
  await submitBookImportChoices(result(id, [issue(a, 'login', '需要登录', true)]), { [a.id]: 'individual' });
  expect((await libraryDB.sourceGroups.get(id))?.sourceIds).toEqual([]);
  expect((await libraryDB.sourceGroups.get(id))?.acceptedSourceIds).toEqual([]);
  expect((await libraryDB.sourceGroups.get(INDIVIDUAL_BOOK_GROUP))?.sourceIds).toEqual([a.id]);
});
