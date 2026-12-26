import { expect, it } from 'vitest';
import { changedFollowNotices } from './follow-notifications';
import { waitingAvailability, type FollowEntry } from './following';
const row = (id: string, patch: Partial<FollowEntry> = {}): FollowEntry => ({ id, title: id, titleKey: id, kind: 'tv', addedAt: 1, newUpdate: false, availability: waitingAvailability(), ...patch });
const episode = (number: number) => ({ state: 'episodes' as const, episodeCount: number, latestEpisode: number, previewLabels: [] });
const before = (...rows: FollowEntry[]) => new Map(rows.map(row => [row.id, row]));
it('alerts on real episode, feature and PV updates including those synchronized from web', () => {
  const old = [row('series', { availability: episode(3) }), row('movie', { kind: 'movie' }), row('preview')];
  const next = [row('series', { availability: episode(4), newUpdate: true }), row('movie', { kind: 'movie', availability: { ...waitingAvailability(), state: 'feature' }, newUpdate: true }), row('preview', { availability: { ...waitingAvailability(), state: 'pv', previewLabels: ['PV1'] }, newUpdate: true })];
  expect(changedFollowNotices(before(...old), next).map(entry => entry.id)).toEqual(['series', 'movie', 'preview']);
});
it('does not replay old unread entries, newly imported follows or a source change with the same episodes', () => {
  const old = row('series', { availability: episode(4), newUpdate: true });
  const next = row('series', { ...old, checkedAt: 100, progress: { sourceKey: 'another', vodId: '4', title: 'series', episodeIndex: 1, totalEpisodes: 4, playbackPosition: 20, duration: 100, timestamp: 100 } });
  expect(changedFollowNotices(before(old), [next, row('new-import', { newUpdate: true, availability: episode(9) })])).toEqual([]);
});
it('notifies on confirmed completion but not metadata-only totals or regressions', () => {
  const old = row('series', { availability: episode(4), newUpdate: true });
  expect(changedFollowNotices(before(old), [{ ...old, availability: { ...episode(4), totalEpisodes: 12, totalSource: 'douban' } }])).toEqual([]);
  expect(changedFollowNotices(before(old), [{ ...old, availability: { ...episode(4), completed: true } }])).toHaveLength(1);
  expect(changedFollowNotices(before(old), [{ ...old, availability: episode(3) }])).toEqual([]);
});
it('respects viewed/cleared update flags and repeated preview labels', () => {
  const old = row('preview', { availability: { ...waitingAvailability(), state: 'pv', previewLabels: ['PV1', 'PV2'] }, newUpdate: true });
  expect(changedFollowNotices(before(old), [{ ...old, availability: { ...old.availability, previewLabels: ['PV2', 'PV1'] } }])).toEqual([]);
  expect(changedFollowNotices(before(old), [{ ...old, newUpdate: false, availability: { ...old.availability, previewLabels: ['PV3'] } }])).toEqual([]);
});
