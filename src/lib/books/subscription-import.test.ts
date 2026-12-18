import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { autoImportBookSubscription, keepBookImportIssues, readableBookSource, resolveBookSubscription } from './subscription-import';
import { libraryDB, importBookSources, importBookSubscription, saveSourceHealth, removeBookSources, exportLibrary, importLibrary } from './storage';
import { parseBookSources, readLibraryBackup } from './sources';
import { sourceFingerprint, BOOK_HEALTH_MAX_AGE } from './source-health';
import { INDIVIDUAL_BOOK_GROUP, activeBookSources, bookGroupSources } from './source-groups';
import type { BookSource, BookSourceHealth } from './types';

const source = (name: string) => parseBookSources(JSON.stringify({ bookSourceName: name, bookSourceUrl: `https://${name}.example.com`, searchUrl: '/search', ruleSearch: { bookList: '.book' } })).sources[0];
const a = source('alpha'), b = source('beta'), c = source('gamma');
const report = (s: BookSource, readable = true): BookSourceHealth => ({ sourceId: s.id, fingerprint: sourceFingerprint(s), status: readable ? 'ready' : 'empty', checkedAt: Date.now(), ms: 20, steps: [{ stage: 'content', status: readable ? 'ok' : 'empty', ms: 20, message: readable ? '正文已读取' : '没有阅读样本' }] });
const signal = () => AbortSignal.timeout(10000);
beforeEach(async () => { await libraryDB.delete(); await libraryDB.open(); });
afterEach(async () => { await libraryDB.delete(); });
it('automatically names subscriptions from a link and keeps an existing custom name', async () => {
  expect(resolveBookSubscription({ name: '', url: 'https://raw.githubusercontent.com/Example/Books/main/list' }, [])).toMatchObject({ name: 'Example 书源' });
  const group = { id: 'group', kind: 'subscription' as const, name: '自定义名称', url: 'https://feeds.example.com/list', sourceIds: [], createdAt: 1, updatedAt: 1 };
  expect(resolveBookSubscription({ name: '', url: group.url }, [group])).toMatchObject({ id: group.id, name: group.name });
});
it('deduplicates, reuses fresh matching checks and imports only readable candidates automatically', async () => {
  await importBookSources([{ ...a, enabled: false, preferred: true }]);
  await saveSourceHealth(a, report(a));
  const probe = vi.fn(async (s: BookSource) => report(s, s.id !== c.id));
  const result = await autoImportBookSubscription([a, a, { ...b, enabled: false }, c], { name: '自动订阅' }, { signal: signal(), probe });
  expect(result).toMatchObject({ imported: 2, duplicates: 1, reused: 1 }); expect(probe).toHaveBeenCalledTimes(2);
  expect(await libraryDB.sources.count()).toBe(2); expect(await libraryDB.sources.get(c.id)).toBeUndefined();
  expect(await libraryDB.sources.get(a.id)).toMatchObject({ enabled: false, preferred: true });
  expect(await libraryDB.sources.get(b.id)).toMatchObject({ enabled: true });
  expect((await libraryDB.sourceGroups.get(result.groupId))?.sourceIds).toEqual([a.id, b.id]);
  expect(result.issues.map(issue => issue.source.id)).toEqual([c.id]);
});
it('keeps an archived source disabled after a successful subscription probe', async () => {
  const result = await autoImportBookSubscription([{ ...a, enabled: false }], { name: '数据源包' }, {
    signal: signal(), preserveEnabled: true, probe: async s => report(s),
  });
  expect(result.imported).toBe(1);
  expect(await libraryDB.sources.get(a.id)).toMatchObject({ enabled: false });
});
it('keeps readable partial sources while rejecting pages without actual chapter text', async () => {
  expect(readableBookSource({ ...report(a), status: 'partial' })).toBe(true);
  expect(readableBookSource({ ...report(a, false), status: 'partial' })).toBe(false);
  const result = await autoImportBookSubscription([a], { name: '部分可用' }, { signal: signal(), probe: async s => ({ ...report(s), status: 'partial' }) });
  expect(result.imported).toBe(1); expect(result.issues).toHaveLength(0);
});
it('only retains selected failed sources as disabled individual entries', async () => {
  const result = await autoImportBookSubscription([a, b], { name: '异常订阅' }, { signal: signal(), probe: async s => report(s, false) });
  expect(result.imported).toBe(0); expect(await libraryDB.sources.count()).toBe(0);
  expect((await libraryDB.sourceGroups.get(result.groupId))?.sourceIds).toEqual([]);
  expect(await keepBookImportIssues([result.issues[1]])).toBe(1);
  expect(await libraryDB.sources.count()).toBe(1); expect(await libraryDB.sources.get(b.id)).toMatchObject({ enabled: false });
  expect((await libraryDB.sourceGroups.get(INDIVIDUAL_BOOK_GROUP))?.sourceIds).toEqual([b.id]);
  expect((await libraryDB.sourceHealth.get(b.id))?.status).toBe('empty');
});
it('never overwrites a working existing rule with a failed subscription rule', async () => {
  await importBookSources([{ ...a, preferred: true }]); await saveSourceHealth(a, report(a));
  const replacement = { ...a, searchUrl: '/broken-rule' };
  const result = await autoImportBookSubscription([replacement], { name: '更新失败' }, { signal: signal(), probe: async s => report(s, false) });
  expect(await libraryDB.sources.get(a.id)).toMatchObject({ searchUrl: '/search', preferred: true });
  await keepBookImportIssues(result.issues);
  expect(await libraryDB.sources.get(a.id)).toMatchObject({ searchUrl: '/search', preferred: true });
  expect((await libraryDB.sourceHealth.get(a.id))?.status).toBe('ready');
});
it('respects source removals and edits that happen during detection', async () => {
  await importBookSources([a]);
  const result = await autoImportBookSubscription([a], { name: '并发保护' }, { signal: signal(), probe: async s => { await removeBookSources([a.id]); return report(s); } });
  expect(result.imported).toBe(0); expect(result.issues[0].conflict).toBe(true);
  expect(await libraryDB.sources.get(a.id)).toBeUndefined();
  expect(await keepBookImportIssues(result.issues)).toBe(0);
  expect(await libraryDB.sources.get(a.id)).toBeUndefined();
});
it('preserves enablement and priority changes made while detection is running', async () => {
  await importBookSources([a]);
  await autoImportBookSubscription([a], { name: '保留选择' }, { signal: signal(), probe: async s => { await libraryDB.sources.update(a.id, { enabled: false, preferred: true }); return report(s); } });
  expect(await libraryDB.sources.get(a.id)).toMatchObject({ enabled: false, preferred: true });
});
it('cancels the entire import before writing source rules, memberships or checks', async () => {
  await importBookSources([a]); const before = await libraryDB.sourceGroups.toArray();
  const controller = new AbortController();
  await expect(autoImportBookSubscription([{ ...a, searchUrl: '/changed' }, b], { name: '停止检测' }, { signal: controller.signal, probe: async s => { controller.abort(); return report(s); } })).rejects.toThrow();
  expect(await libraryDB.sources.count()).toBe(1); expect(await libraryDB.sources.get(a.id)).toMatchObject({ searchUrl: '/search' });
  expect(await libraryDB.sourceGroups.toArray()).toEqual(before); expect(await libraryDB.sourceHealth.count()).toBe(0);
});
it('rechecks stale results and converts transport failures into selectable review entries', async () => {
  await importBookSources([a]); await saveSourceHealth(a, { ...report(a), checkedAt: Date.now() - BOOK_HEALTH_MAX_AGE - 1 });
  const probe = vi.fn(async () => { throw new Error('连接暂时失败'); });
  const result = await autoImportBookSubscription([a], { name: '重新检测' }, { signal: signal(), probe });
  expect(probe).toHaveBeenCalledOnce(); expect(result.issues[0].health.status).toBe('failed');
  expect(await libraryDB.sources.get(a.id)).toBeDefined();
});
it('processes a subscription larger than the manual batch limit with at most two concurrent probes', async () => {
  let active = 0, maximum = 0;
  const sources = Array.from({ length: 101 }, (_, i) => source(`sample${i}`));
  const result = await autoImportBookSubscription(sources, { name: '完整订阅' }, { signal: signal(), probe: async s => { active++; maximum = Math.max(maximum, active); await new Promise(resolve => setTimeout(resolve, 1)); active--; return report(s); } });
  expect(maximum).toBe(2); expect(result.imported).toBe(101); expect(await libraryDB.sourceHealth.count()).toBe(101);
});
it('withdraws rejected old subscription members from discovery without deleting their configurations', async () => {
  const id = await importBookSubscription([a, b], { name: '旧订阅' });
  const result = await autoImportBookSubscription([a, b], { id, name: '旧订阅' }, { signal: signal(), probe: async s => report(s, s.id === a.id) });
  const groups = await libraryDB.sourceGroups.toArray(), sources = await libraryDB.sources.toArray();
  expect(bookGroupSources(sources, groups, id).map(s => s.id)).toEqual([a.id]);
  expect(activeBookSources(sources, groups).map(s => s.id)).toEqual([a.id]);
  expect(bookGroupSources(sources, groups, INDIVIDUAL_BOOK_GROUP)).toHaveLength(0);
  expect(await libraryDB.sources.get(b.id)).toBeDefined();
  const backup = readLibraryBackup(JSON.parse(JSON.stringify(await exportLibrary())));
  await libraryDB.delete(); await libraryDB.open(); await importLibrary(backup);
  expect(activeBookSources(await libraryDB.sources.toArray(), await libraryDB.sourceGroups.toArray()).map(s => s.id)).toEqual([a.id]);
  await keepBookImportIssues(result.issues);
  expect(bookGroupSources(await libraryDB.sources.toArray(), await libraryDB.sourceGroups.toArray(), INDIVIDUAL_BOOK_GROUP).map(s => s.id)).toEqual([b.id]);
});
it('retries rejected members on the next update and restores their subscription visibility after recovery', async () => {
  const id = await importBookSubscription([a], { name: '恢复订阅' });
  await autoImportBookSubscription([a], { id, name: '恢复订阅' }, { signal: signal(), probe: async s => report(s, false) });
  const probe = vi.fn(async (s: BookSource) => report(s));
  await autoImportBookSubscription([a], { id, name: '恢复订阅' }, { signal: signal(), probe });
  expect(probe).toHaveBeenCalledOnce();
  expect((await libraryDB.sourceGroups.get(id))?.excludedSourceIds).toEqual([]);
  expect(activeBookSources(await libraryDB.sources.toArray(), await libraryDB.sourceGroups.toArray())).toHaveLength(1);
});
