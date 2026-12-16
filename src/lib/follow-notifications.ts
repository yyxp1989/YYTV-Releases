import { hasFollowUpdate, type FollowEntry } from './following';

export type FollowNotice = Pick<FollowEntry, 'id' | 'title'> & {
  availability: Pick<FollowEntry['availability'], 'state' | 'latestEpisode' | 'completed' | 'previewLabels'>;
};

/** Only transitions on existing follows notify; unread badges from earlier launches do not replay. */
export function changedFollowNotices(before: Map<string, FollowEntry>, after: FollowEntry[]): FollowNotice[] {
  return after.filter(entry => {
    const previous = before.get(entry.id);
    return previous && entry.newUpdate && hasFollowUpdate(previous.availability, entry.availability);
  }).map(({ id, title, availability: { state, latestEpisode, completed, previewLabels } }) => ({ id, title, availability: { state, latestEpisode, completed, previewLabels } }));
}
