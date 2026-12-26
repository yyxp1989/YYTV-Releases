import { sameAchievementWork, type AchievementAward } from './achievements';
import { catalogYear } from './catalog';
import coverHosts from './friends-cover-hosts.json';

export type FriendKind = 'movie' | 'tv' | 'anime' | 'short';
export type RecommendationStatus = 'shared' | 'watching' | 'watched' | 'following';
export type FriendWork = {
  kind: FriendKind;
  title: string;
  cover?: string;
  year?: number;
  season?: number;
  doubanId?: string;
  bangumiId?: string;
  imdbId?: string;
  seriesId?: string;
};
export type SharedBook = { kind: 'book' | 'comic'; title: string; author?: string; cover?: string };
export type SharedWork = FriendWork | SharedBook;
export function isSharedBook(work: SharedWork): work is SharedBook {
  return work.kind === 'book' || work.kind === 'comic';
}
export function sharedBookKey(work: SharedBook) {
  return JSON.stringify([work.kind, work.title.trim().toLowerCase(), (work.author || '').trim().toLowerCase()]);
}
export function sameSharedWork(a: SharedWork, b: SharedWork) {
  if (isSharedBook(a) || isSharedBook(b)) return isSharedBook(a) && isSharedBook(b) && sharedBookKey(a) === sharedBookKey(b);
  return sameAchievementWork(a, b) || (a.kind !== 'short' && a.kind === b.kind && (a.season ?? 0) === (b.season ?? 0) &&
    !a.year && !b.year && ![a,b].some(row => row.doubanId || row.bangumiId || row.imdbId) && a.title === b.title);
}

export type FriendDraft = { work: SharedWork; status: RecommendationStatus };
export type FriendPerson = { id: string; publicId: string; name: string; avatar?: string | null };
export type SocialCard = { person: FriendPerson; bio: string; watching?: string | null };
export type Friend = SocialCard & { directScope?: string | null; fan: boolean; mutual: boolean; following: boolean; alias?: string | null; auto: boolean; sharesFinished?: boolean };
export type FriendRequest = { person: FriendPerson; at: number };
export type CircleRole = 'owner' | 'admin' | 'member';
export type Circle = FriendPerson & { about: string; approval: boolean; memberInvite: boolean; count: number; role: CircleRole; pending: number };
export type CircleInvitation = FriendPerson & { inviter: string; expires: number };
export type CirclePreference = 'finished' | 'tracking' | 'share' | 'reply' | 'all' | 'muted';
export type CircleInfo = { members: { person: FriendPerson; role: CircleRole }[]; pending: FriendRequest[]; preferences: Record<CirclePreference, boolean> };
export type FriendHome = { friends: Friend[]; requests: FriendRequest[]; blocks: FriendPerson[]; circles: Circle[]; circleInvitations: CircleInvitation[] };
export type FriendView = 'received' | 'circles' | 'finished' | 'sent' | 'friends';
export type FriendStatus = { configured: boolean; account: FriendPerson | null; unread: number; auto?: boolean; setup?: boolean; pendingBinding?: boolean; signedOut?: boolean; expired?: boolean; recent?: boolean; unreadBy?: Partial<Record<FriendView, number>> };
export type ReactionKind = 'want' | 'seen' | 'tracking';
export type Reactions = Record<ReactionKind, { mine: boolean; count: number }> & { completed: number };
export type FriendThread = {
  id: string; scopeId: string; circle?: string | null; scopeName: string; work: SharedWork; author: FriendPerson;
  text: string; status: RecommendationStatus | null; unread: number; spoiler: boolean; at: number;
  recommenders: FriendPerson[]; recommendationCount: number; reactions: Reactions | null;
};
export type FriendNote = {
  id: number; author: FriendPerson; text: string; status: RecommendationStatus | null;
  at: number; spoiler: boolean; replyName?: string | null;
};
export type FriendFinished = { scopeId?: string; fans?: boolean; id: number; threadId: string; work: FriendWork; viewer: FriendPerson; at: number; scopeName: string; circle?: string | null };
export type FeedRank = { threadId: string; work: FriendWork; count: number; reactions: Reactions };
export type FeedMode = 'week' | 'month' | 'recommended' | 'completed';
export type FriendTarget = { kind: 'friend' | 'circle' | 'fans'; id: string };
export type CircleSettings = { name: string; about: string; approval: boolean; memberInvite?: boolean; avatar?: string | null };
type Ok = { ok: true };
type Empty = Record<string, never>;
type Recipients = { work: SharedWork; targets: FriendTarget[]; requestId: string };
type Deliveries = { results: (FriendTarget & { error?: string })[] };
type CircleId = { circleId: string };
type CircleMember = CircleId & { accountId: string };
type FriendId = { friendId: string };
type ThreadId = { threadId: string };
export type FriendAchievement = AchievementAward & { accountId: string; verified?: boolean };
export type AchievementState = { awards: AchievementAward[]; visible: boolean; featured: string[] | null; friends: FriendAchievement[]; badgeIds?: string[]; finishedCount?: number | null };
export type FriendsRpc = {
  'achievement-state': [Empty, AchievementState];
  'achievement-profile': [FriendId & { all?: boolean }, { awards: FriendAchievement[]; finishedCount?: number | null; achievementCount?: number }];
  'achievement-evidence': [Empty, { recommended: FriendWork[]; shared: boolean }];
  'achievement-update': [{ accountId: string; finishedCount?: number; ids?: string[]; visible?: boolean; featured?: string[] | null }, Ok];
  status: [Empty, FriendStatus];
  'account-register': [{ email: string; password: string }, { account: FriendPerson }];
  'password-login': [{ email: string; password: string }, { account: FriendPerson }];
  'account-recover': [{ email: string }, Ok];
  'account-begin': [{ email: string; password: string; currentPassword?: string }, Ok & { setup?: boolean }];
  profile: [Empty, { account: FriendPerson; email: string | null; bio: string; discover: boolean; watching: boolean }];
  'profile-update': [{ name: string; bio?: string; discover?: boolean; watching?: boolean; avatar?: string | null }, { account: FriendPerson }];
  devices: [Empty, { devices: { id: string; name: string; seen: number; current: boolean }[] }];
  'device-remove': [{ id: string }, Ok];
  logout: [Empty, Ok];
  home: [Empty, FriendHome];
  presence: [{ title:string }, Ok];
  'friend-lookup': [{ target: string }, { person: FriendPerson; alreadyFriends: boolean }];
  'friend-request': [{ target: string }, Ok & { state?: 'mutual' | 'following' }];
  'friend-square': [{ after?: string }, { items: SocialCard[]; next: string | null }];
  'friend-auto': [FriendId & { enabled: boolean }, Ok];
  'friend-remove': [FriendId, Ok];
  'friend-block': [FriendId, Ok];
  'friend-unblock': [FriendId, Ok];
  'friend-alias': [FriendId & { alias: string }, Ok];
  'circle-create': [CircleSettings, { id: string }];
  'circle-update': [CircleId & CircleSettings, Ok];
  'circle-preview': [{ code: string }, { name: string; publicId: string; approval: boolean }];
  'circle-join': [{ code: string }, { id: string; state: 'pending' | 'joined' }];
  'circle-info': [CircleId, CircleInfo];
  'circle-invite': [CircleId, { code: string; expires: number }];
  'circle-revoke-invite': [CircleId, Ok];
  'circle-invite-friend': [CircleId & FriendId, Ok];
  'circle-offer-respond': [CircleId & { accept: boolean }, { state?: 'pending' | 'joined'; id?: string }];
  'circle-review': [CircleMember & { accept: boolean }, Ok];
  'circle-preference': [CircleId & { preference: CirclePreference; enabled: boolean }, Ok];
  'circle-role': [CircleMember & { admin: boolean }, Ok];
  'circle-transfer': [CircleMember, Ok];
  'circle-remove': [CircleMember, Ok];
  'circle-leave': [CircleId, Ok];
  'circle-delete': [CircleId, Ok];
  'circle-rank': [CircleId & { mode: FeedMode }, { items: FeedRank[] }];
  'share-index': [Empty, { items: {id:string; work:SharedWork}[] }];
  'share-edit': [ThreadId & {text:string}, Ok];
  'share-remove': [ThreadId, Ok];
  feed: [{ view: 'posts' | Exclude<FriendView, 'friends'>; circleId?: string; before?: number; kind?: FriendKind; mine?: boolean }, { items: (FriendThread | FriendFinished)[]; next: number | null }];
  share: [Recipients & { status: RecommendationStatus; text: string; includeFinished?: boolean; spoiler?: boolean }, Deliveries];
  finished: [Recipients, Deliveries];
  'finished-auto': [{ work: FriendWork; at: number; requestId: string }, Ok];
  'finished-remove': [ThreadId, Ok];
  'recent-read': [{ through: number }, Ok];
  thread: [ThreadId & { before?: number }, { work: SharedWork; notes: FriendNote[]; next: number | null; moderator: boolean }];
  note: [ThreadId & { text: string; requestId: string; spoiler?: boolean; replyTo?: number }, Ok];
  'note-delete': [ThreadId & { noteId: number }, Ok];
  read: [ThreadId & { through: number }, Ok];
  react: [ThreadId & { kind: ReactionKind; enabled: boolean }, Reactions];
};
export const friendsKey = ['friends'] as const;
export const friendsStatusKey = [...friendsKey, 'status'] as const;
export const friendsStateLabels: Record<RecommendationStatus, string> = { shared: '推荐', watching: '观看中', watched: '已看完', following: '追更' };
export const bookKindLabels = { book: '小说', comic: '漫画' };
export const friendKindLabels: Record<FriendKind, string> = { movie: '电影', tv: '剧集', anime: '动漫', short: '短剧' };

export function canUseFriends() {
  return typeof window !== 'undefined' && typeof window.libreTVDesktop?.friends === 'function';
}
export async function friendsCall<K extends keyof FriendsRpc>(action: K, input: FriendsRpc[K][0]): Promise<FriendsRpc[K][1]> {
  try {
    const call = window.libreTVDesktop?.friends;
    if (!call) throw new Error('请在 YYTV 桌面端使用好友功能');
    return await call(action, input);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : '好友操作未能完成');
  }
}

export function friendCover(cover?: string) {
  if (!cover || cover.length > 1200) return;
  try {
    const url = new URL(cover);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !coverHosts.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) return;
    url.search = '';
    url.hash = '';
    return url.href;
  } catch { return; }
}

export function friendWork(input: { kind?: string; title: string; cover?: string; year?: string | number; doubanId?: string; bangumiId?: string; imdbId?: string; seriesId?: string }): FriendWork | undefined {
  const title = input.title.trim();
  const kind = input.kind;
  if (!title || (kind !== 'movie' && kind !== 'tv' && kind !== 'anime' && kind !== 'short')) return;
  const { doubanId, bangumiId, imdbId, seriesId } = input;
  if (kind === 'short' && !seriesId) return;
  const year = Number(catalogYear(String(input.year || ''))) || undefined;
  const seasonMatch = /(?:第([1-9]\d?)季|season\s*([1-9]\d?))\s*$/i.exec(title);
  const cover = friendCover(input.cover);
  return { kind, title, cover, year, doubanId, bangumiId, imdbId, seriesId,
    ...(seasonMatch && { season: Number(seasonMatch[1] || seasonMatch[2]) }) };
}

export function friendRequestId() {
  return crypto.randomUUID().replaceAll('-', '');
}

export function recordFriendsCompletion(work: FriendWork | undefined) {
  if (work && canUseFriends()) void friendsCall('finished-auto', { work, at: Date.now(), requestId: friendRequestId() }).catch(() => {});
}
