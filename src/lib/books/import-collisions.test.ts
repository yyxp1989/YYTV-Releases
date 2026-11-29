import { expect, it } from 'vitest';
import { findBookImportCollisions, resolveBookImportCollisions } from './import-collisions';
import { parseBookSources } from './sources';
import { individualBookGroup } from './source-groups';
import type { BookSourceGroup } from './types';

const source = (name: string) => parseBookSources(JSON.stringify({ bookSourceName: name, bookSourceUrl: `https://${name}.example.com/`, ruleSearch: { bookList: '.book' }, searchUrl: '/search' })).sources[0];
const a = { ...source('alpha'), enabled: false, preferred: true }, b = source('beta');
const group: BookSourceGroup = { id: 'subscription-a', kind: 'subscription', name: '我的订阅', sourceIds: [a.id], createdAt: 1, updatedAt: 1 };
const changed = { ...a, enabled: true, preferred: false, searchUrl: '/new-search' };

it('compares all saved sources across subscription and independent groups by address, not name', () => {
  const duplicates = findBookImportCollisions([{ ...a, bookSourceName: '改名的源' }, b], [a], [individualBookGroup([a.id]), group]);
  expect(duplicates).toHaveLength(1); expect(duplicates[0]).toMatchObject({ groups: ['独立书源', '我的订阅'], changed: false });
  expect(findBookImportCollisions([{ ...b, bookSourceName: a.bookSourceName }], [a], [group])).toEqual([]);
});
it('shows changed executable rules while ignoring enablement and priority differences', () => {
  expect(findBookImportCollisions([changed], [a], [group])[0].changed).toBe(true);
  expect(findBookImportCollisions([{ ...a, enabled: true, preferred: false }], [a], [group])[0].changed).toBe(false);
});
it('defaults to existing rules, updates only on request and preserves current user settings', () => {
  const collisions = findBookImportCollisions([changed, b], [a], [group]);
  expect(resolveBookImportCollisions([changed, b], collisions, [a], {})).toEqual([a, b]);
  const updated = resolveBookImportCollisions([changed, b], collisions, [a], { [a.id]: 'update' });
  expect(updated[0]).toMatchObject({ searchUrl: '/new-search', enabled: false, preferred: true });
  expect(a.searchUrl).toBe('/search');
});
it('skips duplicate sources completely while retaining new sources and supports skipping all', () => {
  const collisions = findBookImportCollisions([changed, b], [a], [group]);
  expect(resolveBookImportCollisions([changed, b], collisions, [a], { [a.id]: 'skip' })).toEqual([b]);
  expect(resolveBookImportCollisions([changed], collisions, [a], { [a.id]: 'skip' })).toEqual([]);
});
it('uses the latest saved rules on keep and prevents overwriting rules edited during review', () => {
  const collisions = findBookImportCollisions([changed], [a], [group]), latest = { ...a, searchUrl: '/user-edited', preferred: false };
  expect(resolveBookImportCollisions([changed], collisions, [latest], {})).toEqual([latest]);
  expect(() => resolveBookImportCollisions([changed], collisions, [latest], { [a.id]: 'update' })).toThrow('已变化');
});
it('does not resurrect removed sources or silently overwrite new conflicts', () => {
  const collisions = findBookImportCollisions([changed], [a], [group]);
  expect(() => resolveBookImportCollisions([changed], collisions, [], {})).toThrow('已被移除');
  expect(() => resolveBookImportCollisions([b], [], [b], {})).toThrow('新的重复');
  expect(() => resolveBookImportCollisions([changed], collisions, [a], { [a.id]: 'invalid' as never })).toThrow('选项无效');
});
