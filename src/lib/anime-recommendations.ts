import { DEFAULT_CATALOG_FILTERS, type CatalogFilters, type RecommendItem } from './recommend-catalog';
import { regionGroup } from './recommend-regions';
import type { HeroCandidate, HeroDeck } from './hero-shuffle';

export function defaultAnime(filters: CatalogFilters) {
  return filters.kind === 'anime' && (Object.keys(DEFAULT_CATALOG_FILTERS) as (keyof CatalogFilters)[])
    .every(key => key === 'kind' || filters[key] === DEFAULT_CATALOG_FILTERS[key]);
}

export function animeRegion(item: RecommendItem) {
  return item.regions.map(regionGroup).find(region => region === '日本' || region === '中国') || '其他';
}

function freshness(item: RecommendItem, now: Date) {
  const year = now.getFullYear();
  if (item.ongoing || (item.date && Number(item.year) === year && Math.floor((Number(item.date.slice(5, 7)) - 1) / 3) === Math.floor(now.getMonth() / 3))) return 3;
  return Number(item.year) === year ? 2 : Number(item.year) === year - 1 ? 1 : 0;
}

export function recentAnime(item: RecommendItem) {
  return !!item.bangumiId && freshness(item, new Date()) >= 2;
}

// Rank each upstream page separately so loading more cannot displace visible cards.
export function rankAnime(items: RecommendItem[], now = new Date()) {
  const groups = { 日本: [] as RecommendItem[], 中国: [] as RecommendItem[], 其他: [] as RecommendItem[] };
  for (const item of items) groups[animeRegion(item)].push(item);
  for (const [region, list] of Object.entries(groups)) {
    list.sort((a, b) => Number(!!b.bangumiId) - Number(!!a.bangumiId) || freshness(b, now) - freshness(a, now));
    // Douban supplements sparse regions only. Its own chart order never displaces a Bangumi result.
    const minimum = region === '其他' ? 2 : 9;
    const count = list.filter(item => item.bangumiId).length;
    if (count) list.splice(Math.max(minimum, count));
    else if (items.some(item => item.bangumiId)) list.splice(minimum);
  }
  const ranked: RecommendItem[] = [];
  let japan = true;
  while (groups.日本.length || groups.中国.length || groups.其他.length) {
    if (groups.其他.length && (ranked.length % 10 === 4 || !(groups.日本.length || groups.中国.length))) {
      ranked.push(groups.其他.shift()!);
    } else {
      const next = japan ? groups.日本.shift() : groups.中国.shift();
      ranked.push(next || groups.日本.shift() || groups.中国.shift()!);
      japan = !japan;
    }
  }
  return ranked;
}

// Cycle each country independently, including when the smaller pool runs out mid-batch.
export function drawAnimeDeck(pool: HeroCandidate[], previous: HeroDeck, random = Math.random): HeroDeck {
  const byId = new Map(pool.map(item => [item.id, item]));
  const seen = new Set(previous.seen.filter(id => byId.has(id)));
  const ids: string[] = [];
  const first = byId.get(previous.ids[0])?.kind === '日本' ? '中国' : '日本';
  const second = first === '日本' ? '中国' : '日本';
  const groups = [first, second, '其他'].map(kind => [...byId.values()].filter(item => item.kind === kind));
  while (ids.length < Math.min(5, byId.size)) {
    const index = ids.length % 2;
    const group = [groups[index], groups[1 - index], groups[2]].find(list => list.some(item => !ids.includes(item.id)));
    if (!group) break;
    const available = group.filter(item => !ids.includes(item.id));
    if (available.every(item => seen.has(item.id))) for (const item of available) seen.delete(item.id);
    const unseen = available.filter(item => !seen.has(item.id));
    const fresh = unseen.filter(item => !previous.ids.includes(item.id));
    const candidates = fresh.length ? fresh : unseen;
    const preferred = candidates.filter(item => item.priority);
    const choices = preferred.length ? preferred : candidates;
    const id = choices[Math.floor(random() * choices.length)].id;
    ids.push(id);
    seen.add(id);
  }
  return { ids, seen: [...seen] };
}
