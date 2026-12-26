import rankings from '../../desktop/hongguo/rankings.json';

export type HongguoBounds = { x: number; y: number; width: number; height: number; clipTop?: number; overlay?: boolean; showPlaybackInfo?: boolean };
export type HongguoCacheKind = 'online' | 'compat';
export type HongguoCacheItem = { title: string; episodes: number[]; count: number; bytes: number };
export type HongguoCacheSummary = {
  online: { bytes: number; count: number; protectedCount: number; removed: number; failed: number; items?: HongguoCacheItem[] };
  compat: { bytes: number; count: number; blocked: boolean; removed: number; failed: number; items?: HongguoCacheItem[] };
};
export type HongguoCard = {
  id: string;
  seriesId: string;
  title: string;
  cover: string;
  description: string;
  total: number;
  tags?: string[];
  episode?: number;
  seconds?: number;
  date?: number;
  expected?: string;
  itemId?: string;
  reservationGeneration?: number;
  rank?: number;
  heat?: string;
  upcoming?: boolean;
};
export type HongguoHistoryEntry = HongguoCard & { episode: number; seconds: number; timestamp: number };
export type HongguoWatchingHistory = { accountId?: string; rows: HongguoHistoryEntry[] };
export type HongguoAchievementDetails = {
  seriesId: string;
  tags: string[];
  shortSeason?: { key: string; index: number; finale: boolean };
};
export const homeShortHistoryKey = ['home-short-history'] as const;
export const RESUME_SHORT_DRAMA_HISTORY = 'yytv:resume-short-drama-history';
export const OPEN_SHORT_DRAMA_DETAIL = 'yytv:open-short-drama-detail';

const reservationCalendar = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
function validScheduleTime(time: number | undefined): time is number {
  return typeof time === 'number' && time > 0 && time < 8.64e15;
}

const schedulePending = { label: '上线时间待定', dateTime: undefined };

export function hongguoReservationDate(card: Pick<HongguoCard, 'date' | 'expected'>, online: boolean, now = Date.now()) {
  const today = reservationCalendar.format(now);
  if (validScheduleTime(card.date)) {
    const date = reservationCalendar.format(card.date);
    if (!online && date < today) return schedulePending;
    return { label: date, dateTime: date };
  }
  if (online) return undefined;
  const expected = card.expected?.match(/(?:(\d{4})年\s*)?(\d{1,2})月\s*(\d{1,2})[日号]/);
  if (!expected) return undefined;
  const [, year, rawMonth, rawDay] = expected;
  const month = Number(rawMonth), day = Number(rawDay);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(Number(year || 2000), month, 0)).getUTCDate()) return undefined;
  const date = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  // Only infer a year rollover for a December listing announcing January.
  const rollover = today.slice(5, 7) === '12' && month === 1;
  if (year ? `${year}-${date}` < today : date < today.slice(5) && !rollover) return schedulePending;
  return { label: year ? `${year}-${date}` : `${month}月${day}日`, dateTime: year ? `${year}-${date}` : `--${date}` };
}

export function sortPendingReservations<T extends Pick<HongguoCard, 'date' | 'expected'>>(cards: readonly T[], now = Date.now()): T[] {
  const today = reservationCalendar.format(now);
  const year = Number(today.slice(0, 4));
  const scheduled = cards.map(card => {
    const date = hongguoReservationDate(card, false, now)?.dateTime;
    if (!date) return { card, time: Infinity };
    if (validScheduleTime(card.date)) return { card, time: card.date };
    // For estimates without a year, use the next occurrence in Shanghai time.
    const day = date.startsWith('--')
      ? `${date.slice(2) < today.slice(5) ? year + 1 : year}${date.slice(1)}`
      : date;
    const time = Date.parse(day + 'T00:00:00+08:00');
    return { card, time: Number.isFinite(time) && reservationCalendar.format(time) === day ? time : Infinity };
  });
  return scheduled.sort((a, b) => a.time - b.time).map(item => item.card);
}

export type HongguoEpisode = { index: number; vid?: string; title: string; locked: boolean };
export type HongguoCompletion = { episodes: number[]; markedWatched: boolean; total: number };
export type HongguoDetail = HongguoCard & { episodes: HongguoEpisode[]; completion?: HongguoCompletion };
export type HongguoPlaylist = { enabled: boolean; rows: HongguoCard[] };
export type HongguoPlaybackPrefs = {
  show_reservations_tab: boolean; show_history_tab: boolean;
  cache_next_episode: boolean; auto_delete_watched: boolean;
  playback_codec: 'h265' | 'h264';
  picture_in_picture_mode: 'custom' | 'native';
};
export type HongguoDownloadPrefs = { root: string; nameFormat: string };
export type HongguoDownloadPrefsAction = { action: 'choose-directory' } | { action: 'save-name-format'; format: string };
export type HongguoOriginalNovel = { title: string; author?: string; fanqieId?: string; possible?: boolean };
export type DramaCredit = { group?: string; name: string; role: string; hasWorks?: boolean; avatar?: string; intro?: string };
export type HongguoMetadata = {
  seriesGroupId?: string | null;
  description: string;
  original: string;
  originalNovel?: HongguoOriginalNovel;
  tags: string[];
  cast: string[];
  credits?: DramaCredit[];
  heat?: string;
  rating?: number;
  plays?: number;
  episodeLabel: string;
  completionStatus?: 'ongoing' | 'completed' | 'upcoming' | 'unknown';
  episodeCount?: number;
  publishedAt: number;
  official?: HongguoCard[];
};
export function hongguoEpisodeStatus(total: number, metadata?: Pick<HongguoMetadata, 'completionStatus' | 'episodeCount'>) {
  const count = Math.max(total, metadata?.episodeCount ?? 0);
  if (metadata?.completionStatus === 'upcoming') return '待上线';
  if (metadata?.completionStatus === 'ongoing') return count > 0 ? `已更新至第 ${count} 集` : '连载中';
  if (metadata?.completionStatus === 'completed') return count > 0 ? `已完结 · 共 ${count} 集` : '已完结';
  return count > 0 ? `${count} 集` : '';
}
export type HongguoPlayerInfo = HongguoMetadata & {
  seasons: (HongguoCard & { season: number })[];
  versions: HongguoCard[];
};
export type HongguoSeasonReservation = HongguoCard & {
  season: number;
  status: 'login' | 'available' | 'reserved' | 'online' | 'unavailable';
};
export type HongguoRecommendations = { rows: HongguoCard[]; format: string; unavailable?: boolean };
export type HongguoProgress = { episode: number; total: number; completed: boolean };
export type HongguoProgressIndex = Record<string, HongguoProgress>;
export function hongguoProgressBadge(card: Pick<HongguoCard, 'total' | 'episode'>, progress?: HongguoProgress) {
  if (progress?.completed && progress.total > 0 && progress.total >= card.total) return '已看完';
  const episode = progress?.episode ?? card.episode ?? 0;
  return episode >= 3 ? `看到${episode}` : '';
}
export type HongguoEvent =
  | { kind: 'account'; error: string }
  | { kind: 'library'; list: 'favorites' | 'reservations' }
  | { kind: 'progress'; marked?: boolean; finished?: boolean }
  | { kind: 'completed'; card: HongguoCard }
  | { kind: 'playing'; id: string }
  | { kind: 'favorites' }
  | { kind: 'playlist'; list: HongguoPlaylist }
  | { kind: 'recommendations'; id: string; result: HongguoRecommendations }
  | { kind: 'season'; detail: HongguoDetail; episode: number }
  | { kind: 'player-scroll'; delta: number }
  | { kind: 'episode'; id: string; episode: number };
export type HongguoRankGroup = keyof typeof rankings.groups;
export type HongguoCatalogGroup = Exclude<HongguoRankGroup, 'all'>;
export type HongguoCatalogGenre = { slug: string; label: string };
export type HongguoRankBoard = keyof typeof rankings.labels;
export const hongguoRankGroups = Object.entries(rankings.groups).map(([id, group]) => ({
  id: id as HongguoRankGroup, label: group.label, boards: group.boards as HongguoRankBoard[],
}));
export const hongguoRankLabels = rankings.labels;
export type HongguoList = {
  favoriteGeneration?: number;
  rows: HongguoCard[];
  hasMore?: boolean;
  signedIn?: boolean;
  error?: string;
  at?: number;
  limited?: boolean;
  newIds?: string[];
};
export type HongguoSerial = Pick<HongguoCard, 'id' | 'seriesId' | 'title' | 'cover' | 'total'> & {
  status: 'ongoing' | 'completed';
  unread: boolean;
  checkedAt: number;
};
export type HongguoReservations = {
  signedIn: boolean;
  pending?: HongguoCard[];
  online?: HongguoCard[];
  newIds?: string[];
  at?: number;
  error?: string;
};
export function hongguoCoverUrl(cover: string): string {
  return /^https:\/\/p[0-9]+-reading-sign\.fqnovelpic\.com\/[^?#]+\.hei[cf](?:\?|$)/i.test(cover)
    ? `/__yytv/hongguo-cover?${new URLSearchParams({ url: cover })}` : cover;
}
export type HongguoLoginReason = 'required' | 'expired';

export type HongguoBridge = {
  credits: [{ id: string }, DramaCredit[]];
  'creator-works': [{ id: string; name: string; group?: string; page: number; cursor: string },
    { rows: HongguoCard[]; next?: { page: number; cursor: string } }];
  discover: [{ group: HongguoRankGroup; board: HongguoRankBoard; page: number }, HongguoList];
  feed: [{ group: HongguoRankGroup; playlist: 'recommend' | 'hot' | 'new'; session?: string; recent: string[] } | undefined,
    { rows: HongguoCard[]; reserve: HongguoCard[]; session?: string }];
  catalog: [{ group: HongguoCatalogGroup; genre?: string; page: number }, HongguoList & { genres: HongguoCatalogGenre[] }];
  search: [{ query: string; page?: number }, HongguoList];
  suggest: [{ query: string }, string[]];
  details: [{ id: string; offlineEpisode?: number }, HongguoDetail];
  metadata: [{ id: string; official?: boolean }, HongguoMetadata];
  'set-watched': [{ id: string; watched: boolean }, HongguoCompletion];
  'player-info': [{ id: string }, HongguoPlayerInfo];
  'season-reservation': [{ id: string }, HongguoSeasonReservation | null];
  'reserve-next-season': [{ id: string; nextId: string }, HongguoSeasonReservation['status'] | 'already-reserved' | 'unconfirmed'];
  'player-recommendations': [{ id: string }, HongguoRecommendations];
  topic: [{ id: string; tag: string; page: number }, HongguoList];
  playlist: [{ enabled?: boolean; add?: HongguoCard; remove?: string }, HongguoPlaylist];
  'playback-prefs': [Partial<HongguoPlaybackPrefs>, HongguoPlaybackPrefs];
  play: [{ id: string; episode?: number; account?: boolean; recommendation?: boolean }, true];
  history: [{ account: boolean; force?: boolean }, HongguoList];
  'history-episode-total': [{ id: string }, number | null];
  progress: [undefined, HongguoProgressIndex];
  account: [undefined, { nickname: string } | null];
  login: [undefined, true];
  'login-qr': [{ action: 'start' } | { action: 'poll' | 'cancel'; loginId: string },
    { image?: string; loginId?: string; status?: 'pending' | 'signed-in' | 'expired' | 'cancelled'; storageWarning?: string }];
  logout: [undefined, true];
  library: [{ kind: 'favorites' | 'pending' | 'online'; force?: boolean }, HongguoList];
  local: [undefined, HongguoCard[]];
  favorite: [{ card: { series_id: string; series_title: string; cover: string; description: string; episode_count: number } }, HongguoCard[]];
  'account-favorite': [{ id: string; enabled: boolean }, { favorite: boolean; cloud: boolean }];
  'favorite-default': [{ card: HongguoBridge['favorite'][0]['card'] }, { favorite: boolean; cloud: boolean }];
  'import-favorites': [undefined, { added: number; already: number; pending: number }];
  back: [undefined, true];
};

export type HongguoDownload = {
  merge?: { progress: number; filename?: string; error?: string };
  id: string;
  title: string;
  status: 'pending' | 'downloading' | 'stopped' | 'failed' | 'completed';
  progress: number;
  error: string;
  seriesId?: string;
  seriesTitle?: string;
  season?: number;
  episode?: number;
};
export type HongguoDownloadAction = 'stop' | 'retry' | 'reveal' | 'merge' | 'reveal-merged';
