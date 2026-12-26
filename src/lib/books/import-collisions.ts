import { sourceFingerprint } from './source-health';
import { mergeBookSources } from './sources';
import { INDIVIDUAL_BOOK_GROUP_NAME } from './source-groups';
import type { BookSource, BookSourceGroup } from './types';

export type BookCollisionChoice = 'existing' | 'update' | 'skip';
export interface BookImportCollision { incoming: BookSource; existing: BookSource; groups: string[]; changed: boolean }
export interface BookImportReview { sources: BookSource[]; reviewed: boolean }
export type ReviewBookSources = (sources: BookSource[], signal?: AbortSignal) => Promise<BookImportReview | undefined>;

export function findBookImportCollisions(incoming: BookSource[], existing: BookSource[], groups: BookSourceGroup[]): BookImportCollision[] {
  const before = new Map(existing.map(s => [s.id, s]));
  return incoming.flatMap(source => {
    const saved = before.get(source.id); if (!saved) return [];
    const memberships = groups.filter(g => g.sourceIds.includes(source.id)).map(g => g.kind === 'individual' ? INDIVIDUAL_BOOK_GROUP_NAME : g.name);
    return [{ incoming: source, existing: saved, groups: memberships.length ? memberships : [INDIVIDUAL_BOOK_GROUP_NAME], changed: sourceFingerprint(saved) !== sourceFingerprint(mergeBookSources([saved], [source])[0]) }];
  });
}
/** Resolve against current saved rows: keeping an existing source never reinstates an old rule snapshot. */
export function resolveBookImportCollisions(incoming: BookSource[], collisions: BookImportCollision[], current: BookSource[], choices: Record<string, BookCollisionChoice>): BookSource[] {
  const duplicates = new Map(collisions.map(c => [c.incoming.id, c])), saved = new Map(current.map(s => [s.id, s]));
  return incoming.flatMap(source => {
    const collision = duplicates.get(source.id), now = saved.get(source.id);
    if (!collision) { if (now) throw new Error('检测到新的重复书源，请取消后重新导入'); return [source]; }
    const choice = choices[source.id] || 'existing';
    if (!['existing', 'update', 'skip'].includes(choice)) throw new Error('重复书源处理选项无效');
    if (choice === 'skip') return [];
    if (!now) throw new Error('已有书源已被移除，请取消后重新导入');
    if (choice === 'existing') return [now];
    if (sourceFingerprint(now) !== sourceFingerprint(collision.existing)) throw new Error('已有书源规则已变化，请选择使用现有规则或重新导入');
    return mergeBookSources([now], [source]);
  });
}
