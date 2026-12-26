import { normalizeTitle, titleIdentity } from './catalog';

/**
 * 仅将独立数字或明确的「第 N 季」后缀作为季数别名。
 *
 * `bareNeedsSpace` 区分两侧：
 * - 查询侧传 false：用户习惯直接输入「庆余年2」，数字前没有空格也得认成季数
 * - 标题侧保持 true：必须有空格，避免把片名自带的数字（「电影2」）误判成第二季
 */
export function parseSeasonSuffix(
  title: string,
  allowAnnotations = false,
  bareNeedsSpace = true
): { base: string; season: number; explicit: boolean } | undefined {
  // 标题侧允许「第二季」后跟任意附注：粤语、预告片、【影视解说】、无分隔符的「第二季粤语」都算
  const explicitPattern = allowAnnotations
    ? /^(.*?)\s*第\s*([1-9]\d?|[一二两三四五六七八九十]{1,3})\s*季.*$/u
    : /^(.*?)\s*第\s*([1-9]\d?|[一二两三四五六七八九十]{1,3})\s*季$/u;
  const explicit = title.trim().match(explicitPattern);
  const bare = title.trim().match(bareNeedsSpace ? /^(.*?)\s+([1-9]\d?)$/u : /^(.*?)\s*([1-9]\d?)$/u);
  const match = explicit ?? bare;
  if (!match || !normalizeTitle(match[1])) return undefined;
  const value = match[2];
  const digits = '零一二三四五六七八九';
  let season = Number(value);
  if (!Number.isFinite(season)) {
    const chinese = value.replace('两', '二');
    if (/^[一二三四五六七八九]$/u.test(chinese)) {
      season = digits.indexOf(chinese);
    } else if (/^[一二三四五六七八九]?十[一二三四五六七八九]?$/u.test(chinese)) {
      const [tens, units] = chinese.split('十');
      season = (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
    }
  }
  if (!Number.isFinite(season)) return undefined;
  return { base: match[1], season, explicit: Boolean(explicit) };
}

const romanSeasons = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

function seasonParts(title: string) {
  const normalized = title.normalize('NFKC').trim();
  const explicit = normalized.match(/^(.+?)第\s*[一二两三四五六七八九十0-9]+\s*季(\s+.+)?$/u);
  if (explicit) {
    const part = parseSeasonSuffix(normalized, true);
    if (part?.explicit) return { ...part, suffix: explicit[2] || '' };
  }
  // Unicode 罗马数字可以紧贴片名。ASCII 罗马数字需要分隔符或紧跟汉字，免得把 Matrix 当作第十季。
  const roman = title.trim().match(/^(.+?)([Ⅰ-Ⅹⅰ-ⅹ])(?=\s|$)(.*)$/u)
    ?? normalized.match(/^(.+?)(?:[\s:·–—-]+|(?<=\p{Script=Han}))([IVX]+)(?=\s|$)(.*)$/iu);
  const season = roman ? romanSeasons.indexOf(roman[2].normalize('NFKC').toUpperCase()) + 1 : 0;
  if (roman && season) return { base: roman[1].normalize('NFKC').trim(), season, suffix: roman[3] };
  const parsed = parseSeasonSuffix(normalized);
  if (parsed) return { ...parsed, suffix: '' };
}

export function animeTitleKey(title: string) {
  const parts = seasonParts(title);
  if (!parts) return titleIdentity(title);
  const base = titleIdentity(parts.base).replace(/^(\p{Script=Han}{5,})的(\p{Script=Han}{2,})$/u, '$1$2');
  return JSON.stringify([base, parts.season, titleIdentity(parts.suffix)]);
}

function chineseNumber(n: number) {
  const digits = '零一二三四五六七八九';
  return n < 10 ? digits[n] : (n < 20 ? '' : digits[Math.floor(n / 10)]) + '十' + (n % 10 ? digits[n % 10] : '');
}

// 先尝试两站实际返回的译名，再生成带明确季数的写法。绝不降为裸剧名。
export function animeSearchAliases(title: string, aliases: readonly string[] = []) {
  const parts = seasonParts(title);
  const names = [...aliases];
  if (parts) {
    const { base, season, suffix } = parts;
    names.push(...['第' + chineseNumber(season) + '季', String(season), '第' + season + '季', romanSeasons[season - 1]]
      .filter(Boolean)
      .map(value => base + ' ' + value + suffix));
  }
  const seen = new Set([title.trim()]);
  return names.map(name => name.trim()).filter(name => {
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return true;
  }).slice(0, 4);
}
