import type { BookSource, BookSourceGroup, BookSourceHealth } from './types';
import { mergeBookSources, publicBookUrl } from './sources';
import { currentSourceHealth, sourceFingerprint, sourceHealthStale } from './source-health';
import { libraryDB, importBookSubscription, importBookSources, saveSourceHealth, type BookSubscriptionDraft } from './storage';
import { subscriptionName } from './source-groups';

export interface BookImportIssue { source: BookSource; health: BookSourceHealth; existing: boolean; conflict?: boolean }
export interface BookImportProgress { completed: number; total: number; reused: number }
export interface BookSubscriptionImportResult { groupId: string; name: string; imported: number; duplicates: number; reused: number; issues: BookImportIssue[] }
export type BookImportProbe = (source: BookSource, signal: AbortSignal) => Promise<BookSourceHealth>;
export function readableBookSource(health: BookSourceHealth): boolean {
  return (health.status === 'ready' || health.status === 'partial') && health.steps.some(step => step.stage === 'content' && step.status === 'ok');
}
export function resolveBookSubscription(draft: BookSubscriptionDraft, groups: BookSourceGroup[], fileName?: string): BookSubscriptionDraft {
  const url = draft.url ? publicBookUrl(draft.url) : undefined;
  if (draft.url && !url) throw new Error('请输入有效的 HTTP / HTTPS 订阅地址');
  const existing = draft.id ? groups.find(g => g.id === draft.id) : groups.find(g => g.kind === 'subscription' && g.url === url && url);
  if (draft.id && !existing) throw new Error('该订阅已移除，请重新添加');
  const defaultName = url ? (() => { const u = new URL(url); return u.hostname === 'raw.githubusercontent.com' ? `${u.pathname.split('/').filter(Boolean)[0]} 书源` : `${u.hostname.replace(/^www\./, '')} 书源`; })() : fileName?.replace(/\.json$/i, '').slice(0, 70) || '我的书源';
  let name = draft.name.trim() || existing?.name || defaultName;
  if (!draft.name.trim() && !existing) { let number = 2; while (groups.some(g => g.kind === 'subscription' && g.name === name)) name = `${defaultName} (${number++})`; }
  name = subscriptionName(name);
  if (groups.some(g => g.kind === 'subscription' && g.id !== existing?.id && g.name === name)) throw new Error('订阅名称已存在');
  return { id: existing?.id, name, url };
}
function failedHealth(source: BookSource, message: string): BookSourceHealth {
  return { sourceId: source.id, fingerprint: sourceFingerprint(source), checkedAt: Date.now(), status: 'failed', ms: 0, steps: [{ stage: 'prepare', status: 'error', code: 'network', ms: 0, message: message.slice(0, 180) }] };
}
/** No source writes until the whole job completes; cancellation leaves existing rules intact. */
export async function autoImportBookSubscription(incoming: BookSource[], draft: BookSubscriptionDraft, options: { signal: AbortSignal; probe: BookImportProbe; onProgress?: (progress: BookImportProgress) => void; preserveEnabled?: boolean }): Promise<BookSubscriptionImportResult> {
  const { signal, probe, onProgress } = options;
  signal.throwIfAborted();
  const [before, cached, groups] = await Promise.all([libraryDB.sources.toArray(), libraryDB.sourceHealth.toArray(), libraryDB.sourceGroups.toArray()]);
  const subscription = resolveBookSubscription(draft, groups);
  const original = new Map(before.map(s => [s.id, s])), healthMap = new Map(cached.map(h => [h.sourceId, h]));
  const unique = [...new Map(incoming.map(s => [s.id, s])).values()];
  if (!unique.length) throw new Error('订阅中没有可检测的文本书源');
  const merged = new Map(mergeBookSources(before, unique).map(s => [s.id, s]));
  const rows = unique.map(s => merged.get(s.id)!);
  const checked = new Map<string, BookSourceHealth>(); let cursor = 0, completed = 0, reused = 0;
  onProgress?.({ completed, total: rows.length, reused });
  await Promise.all(Array.from({ length: Math.min(2, rows.length) }, async () => {
    while (cursor < rows.length && !signal.aborted) {
      const source = rows[cursor++], known = currentSourceHealth(source, healthMap.get(source.id));
      let health: BookSourceHealth;
      if (known && readableBookSource(known) && !sourceHealthStale(known)) { health = known; reused++; }
      else {
        try { health = await probe(source, signal); }
        catch (error) { signal.throwIfAborted(); health = failedHealth(source, error instanceof Error ? error.message : '检测请求未完成，请稍后重试'); }
      }
      signal.throwIfAborted();
      if (health.sourceId !== source.id || health.fingerprint !== sourceFingerprint(source)) health = failedHealth(source, '检测结果与当前规则不一致，请重新检测');
      checked.set(source.id, health); completed++; onProgress?.({ completed, total: rows.length, reused });
    }
  }));
  signal.throwIfAborted();
  return libraryDB.transaction('rw', libraryDB.sources, libraryDB.sourceGroups, libraryDB.sourceHealth, async () => {
    signal.throwIfAborted();
    const current = new Map((await libraryDB.sources.toArray()).map(s => [s.id, s]));
    const good: BookSource[] = [], issues: BookImportIssue[] = [];
    for (const source of rows) {
      const previous = original.get(source.id), latest = current.get(source.id), health = checked.get(source.id)!;
      const changed = previous ? !latest || sourceFingerprint(previous) !== sourceFingerprint(latest) : latest && sourceFingerprint(latest) !== sourceFingerprint(source);
      if (changed) { issues.push({ source, health: failedHealth(source, '检测期间本机书源已修改或移除，已保留用户操作'), existing: !!latest, conflict: true }); continue; }
      if (readableBookSource(health)) good.push(latest || options.preserveEnabled ? source : { ...source, enabled: true });
      else issues.push({ source, health, existing: !!latest });
    }
    const groupId = await importBookSubscription(good, subscription, true);
    const savedGroup = (await libraryDB.sourceGroups.get(groupId))!;
    const evaluated = new Set(rows.map(s => s.id)), members = new Set(savedGroup.sourceIds);
    const excluded = new Set((savedGroup.excludedSourceIds || []).filter(id => !evaluated.has(id)));
    const accepted = new Set(savedGroup.acceptedSourceIds || []);
    for (const issue of issues) if (members.has(issue.source.id) && !accepted.has(issue.source.id)) excluded.add(issue.source.id);
    await libraryDB.sourceGroups.update(groupId, { excludedSourceIds: [...excluded] });
    for (const source of rows) if (!issues.some(issue => issue.source.id === source.id && issue.conflict)) await saveSourceHealth(source, checked.get(source.id)!);
    signal.throwIfAborted();
    return { groupId, name: subscription.name, imported: good.length, duplicates: rows.filter(s => original.has(s.id)).length, reused, issues };
  });
}
/** Failed candidates are opt-in, initially disabled; existing working rules are never replaced. */
export async function keepBookImportIssues(issues: BookImportIssue[]): Promise<number> {
  return libraryDB.transaction('rw', libraryDB.sources, libraryDB.sourceGroups, libraryDB.sourceHealth, async () => {
    const rows: BookSource[] = [];
    for (const issue of issues) {
      if (issue.conflict) continue;
      rows.push(await libraryDB.sources.get(issue.source.id) || { ...issue.source, enabled: false });
    }
    await importBookSources(rows, true);
    for (const issue of issues) if (!issue.conflict) await saveSourceHealth(issue.source, issue.health);
    return rows.length;
  });
}
