import type { SearchResultItem } from './types';

const spaceOrDash = /[\s_.‐‑‒–—−-]+/g;
const numberPattern = /(?<![a-z0-9])(?:FC2[\s_-]*(?:PPV[\s_-]*)?\d{4,10}|(?:1PONDO|CARIB(?:BEANCOM)?|PACOPACOMAMA|10MUSUME)[\s_-]+\d{6}[\s_-]+\d{2,4}|N[ -]?\d{4}|[a-z0-9]{2,12}[\s_-]+\d{2,8}[a-z]?(?:[-_]C)?|[a-z]{2,12}\d{2,8}[a-z]?(?:[-_]C)?)(?![a-z0-9])/gi;
const nonCatalogPrefixes = /^(?:HD|FHD|UHD|HDR|HLS|HEVC|AVC|WEB|EP|SEASON|PART|VOL|X264|X265|H264|H265|CD|DVD)$/;

export function withoutQualityLabels(title: string) {
  return title.replace(/[[【(（]\s*(?:[248]K|(?:720|1080|1440|2160)P|(?:U|F)?HD|HEVC|中文字幕|繁體字幕|简体字幕)\s*[\]】)）]/gi, ' ').trim();
}

function canonicalNumber(code: string) {
  const normalized = code.toUpperCase().replace(spaceOrDash, '-');
  const fc2 = /^FC2-?(?:PPV-?)?(\d{4,10})$/.exec(normalized);
  if (fc2) return 'FC2-PPV-' + Number(fc2[1]);
  const uncensored = /^(1PONDO|CARIB(?:BEANCOM)?|PACOPACOMAMA|10MUSUME)-(\d{6})-(\d{2,4})$/.exec(normalized);
  if (uncensored) return `${uncensored[1] === 'CARIBBEANCOM' ? 'CARIB' : uncensored[1]}-${uncensored[2]}-${uncensored[3]}`;
  if (/^N-?\d{4}$/.test(normalized)) return normalized.replace('-', '');
  const standard = /^((?:[A-Z]{2,12}|[A-Z][A-Z0-9]{1,11}(?=-)))-?(\d+)([A-Z]?)(?:-C)?$/.exec(normalized);
  if (standard && !nonCatalogPrefixes.test(standard[1])) return `${standard[1]}-${Number(standard[2])}${standard[3]}`;
}

// Release suffixes distinguish editions, while encodes and resolution labels carry no identity.
export function movieNumber(value: string) {
  const normalized = withoutQualityLabels(value.normalize('NFKC')).replace(/[‐‑‒–—−]/g, '-');
  const codes = new Set((normalized.match(numberPattern) ?? []).flatMap(code => canonicalNumber(code) || []));
  return codes.size === 1 ? [...codes][0] : undefined;
}

export function resolveMovieNumber(number?: string, title?: string, alias?: string) {
  return movieNumber(number ?? '') || movieNumber(title ?? '') || movieNumber(alias ?? '');
}

export function itemMovieNumber(item: Pick<SearchResultItem, 'cmsMetadata' | 'name'>) {
  return resolveMovieNumber(item.cmsMetadata?.catalogNumber, item.name, item.cmsMetadata?.alternateTitle);
}

export function movieTitleWithoutNumber(value: string, number: string | undefined) {
  const title = withoutQualityLabels(value.normalize('NFKC')).replace(/[‐‑‒–—−]/g, '-');
  return (number ? title.replace(numberPattern, code => canonicalNumber(code) === number ? ' ' : code) : title)
    .replace(/\(\s*\)|\[\s*\]|【\s*】/g, ' ').replace(/^[\s_.:：-]+|[\s_.:：-]+$/g, '');
}

export const movieNumberQuery = (number: string) => number.split('-').length > 2 ? number :
  number.replace(/-(\d{1,2})([A-Z]?)$/, (_, digits: string, suffix: string) => '-'+digits.padStart(3, '0')+suffix);
