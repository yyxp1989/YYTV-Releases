import { titleIdentity } from './catalog';
import catalog from './achievement-catalog.json';
import type { FriendWork } from './friends';
import type { HongguoAchievementDetails } from './hongguo';

export type Achievement = (typeof catalog)[number];
export type FinishedWork = FriendWork & {
  tags?: string[]; imdbRating?: number; imdbVotes?: number;
  total?: number; shortSeason?: HongguoAchievementDetails['shortSeason'];
};
export type AchievementAward = { id: string; at: number };
export type AchievementProgress = { badge: Achievement; count: number; works: FinishedWork[] };
export const achievements = catalog;
export const achievementById = new Map(catalog.map(badge => [badge.id, badge]));
export const ACHIEVEMENT_PROFILE_LIMIT = 8;
const expandedShortBadges = new Set([
  'short-spirit-lantern', 'short-spirit-scroll',
  'short-hundred', 'short-ten-seasons', 'short-five-series', 'short-comic-hundred', 'short-dungeon',
  'short-squad', 'short-beasts', 'short-stockpile', 'short-dynasty', 'short-live-love',
  'short-four-seasons', 'short-thousand', 'short-finale',
  'short-length-variety', 'short-five-marathons', 'short-challenge-trio',
]);
export function canSyncAchievement(id: string, badgeIds?: string[]) {
  return achievementById.has(id) && (badgeIds ? badgeIds.includes(id) : !expandedShortBadges.has(id));
}
export const achievementTabs = [
  ['all', '全部成就'], ['movie', '电影成就'], ['tv', '剧集成就'], ['anime', '动漫成就'], ['short', '短剧成就'],
] as const;
export type AchievementTab = typeof achievementTabs[number][0];

const providers = ['doubanId', 'bangumiId', 'imdbId'] as const;
const genres = [
  ['喜剧','搞笑','轻喜剧'], ['悬疑','推理','探案','悬疑推理'], ['爱情','恋爱','言情','都市爱情','古装爱情'],
  ['奇幻','玄幻','奇幻脑洞','异世界'], ['科幻','星际','太空'], ['武侠','江湖'], ['动作'], ['冒险','求生'],
  ['犯罪'], ['历史','年代','民国'], ['家庭'], ['体育','运动'], ['恐怖','惊悚'], ['记录','纪录片'],
  ['战争'], ['音乐','歌舞'], ['剧情'], ['职场'],
];

const tagKey = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '');
export const achievementTags = (value?: string) => value?.split(/[ /／｜|,，、·;；]+/).filter(Boolean) || [];
const episodeTotal = (work: FinishedWork) => work.total && Number.isSafeInteger(work.total) && work.total > 0 ? work.total : 0;

export function sameAchievementWork(a: FriendWork, b: FriendWork) {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'short') return Boolean(a.seriesId && a.seriesId === b.seriesId);
  if ((a.season ?? 0) !== (b.season ?? 0)) return false;
  const common = providers.filter(key => a[key] && b[key]);
  if (common.length) return common.some(key => a[key] === b[key]);
  return Boolean(a.year && a.year === b.year && titleIdentity(a.title) === titleIdentity(b.title));
}

export const finishedWorkKey = (work: FriendWork) => JSON.stringify(work.kind === 'short' && work.seriesId ? [work.kind, work.seriesId] : [
  work.kind, work.seriesId || work.doubanId || work.bangumiId || work.imdbId || titleIdentity(work.title),
  work.season || 0, work.seriesId || work.doubanId || work.bangumiId || work.imdbId ? 0 : work.year || 0,
]);

export function mergeFinishedWorks(rows: FinishedWork[]): FinishedWork[] {
  const byKey = new Map<string, FinishedWork>();
  const byTitle = new Map<string, Set<FinishedWork>>();
  for (const row of rows) {
    const key = finishedWorkKey(row);
    const titleKey = JSON.stringify([row.kind, titleIdentity(row.title), row.season || 0]);
    const sameName = byTitle.get(titleKey) || new Set();
    const previous = byKey.get(key) || [...sameName].find(entry => sameAchievementWork(entry, row));
    if (previous) {
      for (const field of [...providers, 'cover', 'year', 'imdbRating', 'imdbVotes'] as const) {
        if (previous[field] == null && row[field] != null) Object.assign(previous, { [field]: row[field] });
      }
      if (row.tags?.length) previous.tags = [...new Set([...(previous.tags || []), ...row.tags])];
      if (row.kind === 'short') {
        if (episodeTotal(row) > episodeTotal(previous)) previous.total = row.total;
        if (row.shortSeason) previous.shortSeason = row.shortSeason;
      }
      byKey.set(key, previous);
    } else {
      const item = { ...row };
      sameName.add(item);
      byTitle.set(titleKey, sameName);
      byKey.set(key, item);
    }
  }
  const unique = [...new Set(byKey.values())];
  // A legacy copy without a year can borrow identity only when the known work is unambiguous.
  return unique.filter(row => {
    if (row.kind === 'short' || row.year || providers.some(key => row[key])) return true;
    const known = [...(byTitle.get(JSON.stringify([row.kind, titleIdentity(row.title), row.season || 0])) || [])]
      .filter(other => other !== row && (other.year || providers.some(key => other[key])));
    if (known.length !== 1) return !known.length;
    known[0].tags = [...new Set([...(known[0].tags || []), ...(row.tags || [])])];
    return false;
  });
}

function shortSeasonRuns(works: FinishedWork[]) {
  const groups = new Map<string, Map<number, FinishedWork | null>>();
  for (const work of works) {
    const info = work.shortSeason;
    if (!work.seriesId || !info?.key || !Number.isSafeInteger(info.index) || info.index < 1) continue;
    const seasons = groups.get(info.key) ?? new Map<number, FinishedWork | null>();
    seasons.set(info.index, seasons.has(info.index) ? null : work);
    groups.set(info.key, seasons);
  }
  let longest: FinishedWork[] = [];
  let finale: FinishedWork[] = [];
  let fromFirst: FinishedWork[] = [];
  const fourSeasonSeries: FinishedWork[][] = [];
  for (const seasons of groups.values()) {
    const indexes = [...seasons.keys()].sort((a, b) => a - b);
    let run: FinishedWork[] = [];
    let best: FinishedWork[] = [];
    for (const index of indexes) {
      const work = seasons.get(index);
      if (!work || run.at(-1)?.shortSeason?.index !== index - 1) run = [];
      if (!work) continue;
      run.push(work);
      if (run.length > best.length) best = [...run];
      if (run.length === index && index > fromFirst.length) fromFirst = [...run];
      if (index === indexes.at(-1) && index > 1 && run.length === index && work.shortSeason?.finale) finale = run;
    }
    if (best.length > longest.length) longest = best;
    if (best.length >= 4) fourSeasonSeries.push(best);
  }
  return { longest, finale, fromFirst, fourSeasonSeries };
}

// Match complete Hongguo labels only. A generic survival theme must not
// supply the more specific evidence required by short-challenge-trio.
const shortTagAliases = new Map([
  ['奇幻脑洞', '脑洞'], ['时空穿梭', '穿越'], ['修仙问道', '修仙'], ['玄幻仙侠', '仙侠'],
  ['命运翻盘', '逆袭'], ['轻松搞笑', '搞笑'], ['ai漫剧', '漫剧'],
  ...['高能生存', '极限生存', '天灾求生', '冒险求生', '末世求生', '末日求生', '末世生存',
    '末日生存', '公路求生', '规则求生', '考试求生', '生存考试', '考试生存'].map(tag => [tag, '求生'] as const),
]);

export function achievementProgress(rows: FinishedWork[], social?: { recommended: FriendWork[]; shared: boolean }, year = new Date().getFullYear()): AchievementProgress[] {
  const works = mergeFinishedWorks(rows);
  const withTags = works.map(work => ({ work, tags: new Set(work.tags?.flatMap(value => {
    const tag = tagKey(value);
    const alias = work.kind === 'short' && shortTagAliases.get(tag);
    return [tag, tag.replace(/(?:电影|动漫|动画|剧)$/, ''), ...(alias ? [alias] : [])];
  })) }));
  const shorts = withTags.filter(row => row.work.kind === 'short');
  const shortWorks = shorts.map(row => row.work).filter(work => work.seriesId);
  const seasonRuns = shortSeasonRuns(shortWorks);
  const matches = (tags: Set<string>, tagsToFind: string[]) => tagsToFind.some(tag => tags.has(tagKey(tag)));
  const distinctGenres = (pool: typeof withTags, groups: string[][]) => {
    // Find a distinct work for each genre even when a multi-genre title was encountered first.
    const assigned = new Map<FinishedWork, string[]>();
    const assign = (genre: string[], visited: Set<FinishedWork>): boolean => pool.some(row => {
      if (visited.has(row.work) || !matches(row.tags, genre)) return false;
      visited.add(row.work);
      const previous = assigned.get(row.work);
      if (previous && !assign(previous, visited)) return false;
      assigned.set(row.work, genre);
      return true;
    });
    for (const genre of groups) assign(genre, new Set());
    return [...assigned.keys()];
  };
  return catalog.map(badge => {
    let selected = works;
    let count: number | undefined;
    if (badge.kind) {
      const pool = withTags.filter(row => row.work.kind === badge.kind);
      selected = badge.pair ? distinctGenres(pool, badge.pair) :
        pool.filter(({ tags }) => badge.tags?.every(options => matches(tags, options)) ?? true).map(row => row.work);
    }
    switch (badge.id) {
      case 'new-taste': {
        selected = distinctGenres(withTags, genres);
        break;
      }
      case 'retro':
        selected = works.filter(work => work.kind === 'movie' && (work.year || Infinity) <= year - 20);
        break;
      case 'hidden-gem':
        selected = works.filter(work => work.kind === 'movie' && (work.imdbRating ?? 0) >= 7.5 &&
          (work.imdbVotes ?? 0) >= 100 && (work.imdbVotes ?? 0) <= 5000);
        break;
      case 'short-switch': {
        const groups = [['真人剧','真人短剧'], ['漫剧'], ['AI剧','AI短剧']];
        const formats = groups.map(group => shorts.filter(({ tags }) =>
          matches(tags, group) && groups.filter(candidate => matches(tags, candidate)).length === 1).slice(0, 2));
        selected = formats.flat().map(row => row.work);
        break;
      }
      case 'short-ten-seasons':
        selected = seasonRuns.fromFirst.slice(0, badge.target);
        break;
      case 'short-five-series':
        count = seasonRuns.fourSeasonSeries.length;
        selected = seasonRuns.fourSeasonSeries.flat();
        break;
      case 'short-four-seasons':
        selected = seasonRuns.longest;
        break;
      case 'short-finale':
        selected = seasonRuns.finale;
        break;
      case 'short-thousand':
        selected = shortWorks.filter(work => episodeTotal(work) >= 1000);
        break;
      case 'short-five-marathons':
        selected = shortWorks.filter(work => episodeTotal(work) >= 500);
        break;
      case 'short-length-variety':
        selected = [[1, 30], [31, 99], [100, 299], [300, Infinity]].flatMap(([min, max]) => {
          const work = shortWorks.find(work => episodeTotal(work) >= min && episodeTotal(work) <= max);
          return work ? [work] : [];
        });
        break;
      case 'short-challenge-trio':
        selected = distinctGenres(shorts.filter(row => row.work.seriesId), badge.pair ?? []);
        break;
      case 'recommend-hit':
        selected = works.filter(work => social?.recommended.some(other => sameAchievementWork(work, other)));
        break;
      case 'shared-finish':
        selected = [];
        count = social?.shared ? 1 : 0;
        break;
    }
    return { badge, works: selected, count: Math.min(count ?? selected.length, badge.target) };
  });
}
