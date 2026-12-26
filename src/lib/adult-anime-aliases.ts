import { metadataTitleKeys } from './adult-metadata-match';
import { splitAdultAnimeTitle } from './adult-anime-episode';

// 确认过的原名与片源译名。只登记作品名，分集标记单独核对。
const ANIME_ALIASES = [
  { original: '田舎にはこれくらいしか娯楽がない', localized: '乡下几乎没有娱乐活动' },
];

const indexed = ANIME_ALIASES.map(alias => ({
  ...alias,
  originalKeys: metadataTitleKeys(alias.original),
  localizedKeys: metadataTitleKeys(alias.localized),
}));

export function adultAnimeAlias(value: string, partial = false) {
  const { title, episode } = splitAdultAnimeTitle(value);
  const keys = metadataTitleKeys(title);
  const match = (names: string[]) => keys.some(key => names.some(name => name === key ||
    (partial && key.length >= 4 && name.includes(key))));
  const candidates = indexed.filter(entry => match(entry.originalKeys) || match(entry.localizedKeys));
  if (candidates.length !== 1) return;
  const [entry] = candidates;
  return { original: entry.original, localized: entry.localized, episode, isOriginal: match(entry.originalKeys) };
}

export function adultAnimeSourceTerms(query: string, verifiedAliases: string[] = []) {
  const alias = adultAnimeAlias(query, true);
  if (alias) return [...new Set([alias.localized, query, alias.original])].slice(0, 2);
  const alternatives = [...new Set(verifiedAliases.map(name => name.trim().slice(0, 100))
    .filter(name => name !== query && /\p{Script=Han}/u.test(name) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name)))];
  return alternatives.length === 1 ? [query, alternatives[0]] : [query];
}

export function sameAdultAnimeAliasEpisode(left: string, right: string) {
  const a = adultAnimeAlias(left);
  const b = adultAnimeAlias(right);
  return !!a && !!b && a.original === b.original && a.episode !== undefined && a.episode === b.episode;
}
