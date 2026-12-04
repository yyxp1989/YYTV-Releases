import type { BookSource, BookSourceGroup } from './types';
import { object, publicBookUrl } from './sources';

export const INDIVIDUAL_BOOK_GROUP = 'book-sources-individual';
export const INDIVIDUAL_BOOK_GROUP_NAME = '独立书源';
export function subscriptionName(value: string): string {
  const name = value.trim();
  if (!name || name.length > 80) throw new Error('订阅名称请填写 1～80 个字符');
  return name;
}
export function individualBookGroup(sourceIds: string[], now = Date.now()): BookSourceGroup {
  return { id: INDIVIDUAL_BOOK_GROUP, kind: 'individual', name: INDIVIDUAL_BOOK_GROUP_NAME, sourceIds: [...new Set(sourceIds)], createdAt: now, updatedAt: now };
}
export function bookGroupSources(sources: BookSource[], groups: BookSourceGroup[], groupId: string): BookSource[] {
  const membership = new Set(groups.find(g => g.id === groupId)?.sourceIds || []);
  if (groupId === INDIVIDUAL_BOOK_GROUP) {
    const assigned = new Set(groups.flatMap(g => g.sourceIds));
    return sources.filter(s => membership.has(s.id) || !assigned.has(s.id));
  }
  const excluded = new Set(groups.find(g => g.id === groupId)?.excludedSourceIds || []);
  return sources.filter(s => membership.has(s.id) && !excluded.has(s.id));
}
/** Retain rejected configurations for progress/history, while excluding them from source discovery. */
export function activeBookSources(sources: BookSource[], groups: BookSourceGroup[]): BookSource[] {
  const assigned = new Set(groups.flatMap(g => g.sourceIds));
  const active = new Set(groups.flatMap(g => { const excluded = new Set(g.excludedSourceIds || []); return g.sourceIds.filter(id => g.kind === 'individual' || !excluded.has(id)); }));
  return sources.filter(s => s.enabled && (active.has(s.id) || !assigned.has(s.id)));
}
export function readBookSourceGroups(value: unknown, sourceIds: Set<string>): BookSourceGroup[] {
  if (!Array.isArray(value) || value.length > 1000) throw new Error('书源分组资料格式不正确');
  const ids = new Set<string>(), urls = new Set<string>(), names = new Set<string>();
  return value.map(row => {
    if (!object(row) || typeof row.id !== 'string' || !row.id || row.id.length > 200 || ids.has(row.id) || !['individual', 'subscription'].includes(String(row.kind)) || typeof row.name !== 'string' || !Array.isArray(row.sourceIds) || row.sourceIds.length > 5000 || !row.sourceIds.every(id => typeof id === 'string' && sourceIds.has(id)) || !Number.isFinite(row.createdAt) || !Number.isFinite(row.updatedAt) || row.fetchedAt !== undefined && !Number.isFinite(row.fetchedAt)) throw new Error('书源分组资料格式不正确');
    ids.add(row.id);
    const name = subscriptionName(row.name), url = row.url === undefined ? undefined : publicBookUrl(row.url);
    if (row.url !== undefined && !url || row.kind === 'individual' && (row.id !== INDIVIDUAL_BOOK_GROUP || url) || row.kind === 'subscription' && row.id === INDIVIDUAL_BOOK_GROUP) throw new Error('书源分组资料格式不正确');
    if (row.kind === 'subscription') { if (names.has(name) || url && urls.has(url)) throw new Error('订阅名称或地址重复'); names.add(name); if (url) urls.add(url); }
    if (row.excludedSourceIds !== undefined && (!Array.isArray(row.excludedSourceIds) || row.excludedSourceIds.length > 5000 || !row.excludedSourceIds.every(id => typeof id === 'string' && row.sourceIds instanceof Array && row.sourceIds.includes(id)) || row.kind !== 'subscription')) throw new Error('书源分组异常成员格式不正确');
    if (row.acceptedSourceIds !== undefined && (!Array.isArray(row.acceptedSourceIds) || row.acceptedSourceIds.length > 5000 || !row.acceptedSourceIds.every(id => typeof id === 'string' && row.sourceIds instanceof Array && row.sourceIds.includes(id)) || row.kind !== 'subscription')) throw new Error('书源分组保留成员格式不正确');
    if (Array.isArray(row.acceptedSourceIds) && Array.isArray(row.excludedSourceIds) && row.acceptedSourceIds.some(id => (row.excludedSourceIds as unknown[]).includes(id))) throw new Error('书源分组成员状态冲突');
    return { id: row.id, name: row.kind === 'individual' ? INDIVIDUAL_BOOK_GROUP_NAME : name, kind: row.kind, sourceIds: [...new Set(row.sourceIds)] as string[], ...(row.excludedSourceIds !== undefined ? { excludedSourceIds: [...new Set(row.excludedSourceIds as string[])] } : {}), ...(row.acceptedSourceIds !== undefined ? { acceptedSourceIds: [...new Set(row.acceptedSourceIds as string[])] } : {}), url: url || undefined, createdAt: Number(row.createdAt), updatedAt: Number(row.updatedAt), ...(row.fetchedAt !== undefined ? { fetchedAt: Number(row.fetchedAt) } : {}) } as BookSourceGroup;
  });
}
