const FOLLOWING_EVENT = 'libretv:show-following';
// Old in-page callers may still send `tab`; it is ignored now that status is a card tag.
export const SHORT_DRAMA_FOLLOW_PREFIX = 'short-drama:';
export const SHOW_SHORT_DRAMA_RESERVATION = 'yytv:show-short-drama-reservation';
export type FollowingCategory = import('./following').FollowKind | 'shortDrama' | 'books' | 'friends' | 'history' | 'achievements';
export interface FollowingRequest { id?: string; tab?: import('./following').FollowTab; category?: FollowingCategory; draft?: import('./friends').FriendDraft }
export function requestShowFollowing(detail: FollowingRequest = {}): void { window.dispatchEvent(new CustomEvent(FOLLOWING_EVENT, { detail })); }
export function onShowFollowing(listener: (request: FollowingRequest) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<FollowingRequest>).detail || {});
  window.addEventListener(FOLLOWING_EVENT, handler);
  return () => window.removeEventListener(FOLLOWING_EVENT, handler);
}
