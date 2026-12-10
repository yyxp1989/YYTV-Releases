import { Converter } from 'opencc-js';
import { catalogYear, titleIdentity } from './catalog';
import { withoutQualityLabels } from './adult-movie-number';
import type { AdultMetadataCandidate } from './adult-metadata';

const toTraditional = Converter({ from: 'cn', to: 't' });
const fromJapanese = Converter({ from: 'jp', to: 't' });
const toJapanese = Converter({ from: 't', to: 'jp' });

export function titleVariants(value: string) {
  const raw = value.normalize('NFKC').trim();
  const traditional = toTraditional(raw);
  return [...new Set([raw, traditional, toJapanese(traditional)].filter(Boolean))];
}

export function metadataTitleKeys(value: string) {
  return [...new Set(titleVariants(value).map(title =>
    titleIdentity(toTraditional(fromJapanese(withoutQualityLabels(title))))).filter(Boolean))];
}

const candidateTitles = (item: AdultMetadataCandidate) => [item.title, ...(item.aliases ?? [])];

type MetadataIdentity = {
  title: string; alias?: string; number?: string; year?: string; episodes?: number;
};

export function metadataAgrees(candidate: Pick<AdultMetadataCandidate, 'year' | 'episodes'>, target: MetadataIdentity) {
  const year = catalogYear(target.year);
  return (!year || !candidate.year || year === candidate.year) &&
    (!target.episodes || !candidate.episodes || target.episodes === candidate.episodes);
}

function stripFilmCredits(title: string, cast: string[]) {
  const withoutDebut = title.replace(/avdebut$/, '');
  for (const name of cast) {
    if (withoutDebut.length - name.length >= 8 && withoutDebut.endsWith(name)) {
      return withoutDebut.slice(0, -name.length).replace(/avdebut$/, '');
    }
  }
  return withoutDebut;
}

function matchesTitleWithoutFilmCredits(candidate: AdultMetadataCandidate, titles: Set<string>) {
  const cast = (candidate.cast ?? []).flatMap(metadataTitleKeys).filter(name => name.length >= 2)
    .sort((a, b) => b.length - a.length);
  const sourceTitles = new Set([...titles].map(title => stripFilmCredits(title, cast)).filter(title => title.length >= 8));
  return candidateTitles(candidate).flatMap(metadataTitleKeys).some(title => sourceTitles.has(stripFilmCredits(title, cast)));
}

export function pickAdultMetadata(candidates: AdultMetadataCandidate[], target: MetadataIdentity) {
  const titles = new Set([target.title, target.alias].flatMap(title => title ? metadataTitleKeys(title) : []));
  const matchesTitle = (candidate: AdultMetadataCandidate) => candidateTitles(candidate)
    .some(title => metadataTitleKeys(title).some(key => titles.has(key)));
  const matches = candidates.filter(candidate => {
    if (!target.number) return metadataAgrees(candidate, target) && matchesTitle(candidate);
    // Some catalogs use their upload year. Verify both the number and title when years conflict.
    return candidate.number === target.number && (metadataAgrees(candidate, target) ||
      (!target.episodes && (matchesTitle(candidate) || matchesTitleWithoutFilmCredits(candidate, titles))));
  });
  if (matches.length <= 1) return matches[0];
  // A supplied title can distinguish different editions of the same number.
  const exactTitles = matches.filter(matchesTitle);
  return exactTitles.length === 1 ? exactTitles[0] : undefined;
}

const episodeQualifierPattern = /\d+|第[一二三四五六七八九十兩]+[季期卷集話]|[上下前後][卷篇編集部]|特別篇|番外|外傳|劇場版/;
const compactEdition = new RegExp(`${episodeQualifierPattern.source}|ova|ona|oad|special|final`, 'g');
const subtitleEdition = new RegExp(`${episodeQualifierPattern.source}|\\b(?:ova|ona|oad|special|final|part|vol|season)\\b`, 'gi');
const episodeQualifiers = (title: string) => (title.match(compactEdition) ?? []).join('/');

export function animeMainTitleKey(value: string) {
  const match = /^([a-z][a-z ×]+)\s*[:~〜]\s*(\S.*)$/i.exec(value.normalize('NFKC').trim());
  if (!match) return;
  const [, title, subtitle] = match;
  const mainTitle = titleIdentity(title.replaceAll('×', 'x'));
  if (mainTitle.length < 8) return;
  const qualifiers = (toTraditional(fromJapanese(subtitle)).toLowerCase().match(subtitleEdition) ?? []).join('/');
  return `${mainTitle}/${qualifiers}`;
}

export function pickAnimeMainTitle<T extends { candidate: AdultMetadataCandidate; mainTitles: string[] }>(
  entries: T[], target: MetadataIdentity,
) {
  const year = catalogYear(target.year);
  if (!year) return;
  const keys = new Set([animeMainTitleKey(target.title), animeMainTitleKey(target.alias ?? '')].filter(Boolean));
  if (!keys.size) return;
  const matches = entries.filter(entry => entry.candidate.year === year && metadataAgrees(entry.candidate, target) &&
    entry.mainTitles.some(key => keys.has(key)));
  if (matches.length === 1) return matches[0];
}

function oneTitleEdit(a: string, b: string) {
  if (Math.min(a.length, b.length) < 8 || Math.abs(a.length - b.length) > 1) return false;
  if (episodeQualifiers(a) !== episodeQualifiers(b)) return false;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) index++;
  return shorter.slice(index + Number(shorter.length === longer.length)) === longer.slice(index + 1);
}

export function fuzzyAnimeTitleScore(input: string[], names: string[]) {
  let score = 0;
  for (const title of input) for (const name of names) {
    if (oneTitleEdit(title, name)) return 2;
    if (title.length >= 3 && name.includes(title)) score = 1;
  }
  return score;
}
