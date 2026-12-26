import { Converter } from 'opencc-js/t2cn';
import snapshot from './data/javdb-tag-directory.json';

type Catalog = keyof typeof snapshot.catalogs;
type DirectoryTag = { key: string; section: 'movie' | 'anime'; group: string; label: string };
const origin = 'https://javdb.com';
const catalogs: { id: Catalog; name: string; section: DirectoryTag['section'] }[] = [
  { id: 'censored', name: '有码', section: 'movie' },
  { id: 'uncensored', name: '无码', section: 'movie' },
  { id: 'western', name: '欧美', section: 'movie' },
  { id: 'fc2', name: 'FC2', section: 'movie' },
  { id: 'anime', name: '动漫', section: 'anime' },
];
const filterOnly = new Set(['c9', 'c10', 'c11']);
const toSimplified = Converter({ from: 't', to: 'cn' });

export const adultTagKey = (tag: string) => tag.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
export const simplifyAdultTag = (tag: string) => /\p{Script=Han}/u.test(tag) ? toSimplified(tag.trim()) : tag.trim();
const lookupKey = (tag: string) => adultTagKey(simplifyAdultTag(tag));

const byKey = new Map<string, DirectoryTag>();
const byLabel = new Map<string, DirectoryTag[]>();
const byAlias = new Map<string, Set<string>>();
const aliasesByLabel = new Map<string, string[]>();

for (const { id: catalog, section } of catalogs) {
  for (const { code, name, tags } of snapshot.catalogs[catalog]) {
    if (filterOnly.has(code)) continue;
    for (const [id, original, alias] of tags) {
      const key = [catalog, code, id].join(':');
      const label = simplifyAdultTag(original);
      const entry: DirectoryTag = { key, section, group: simplifyAdultTag(name), label };
      byKey.set(key, entry);
      const labelKey = lookupKey(label);
      const labeled = byLabel.get(labelKey) ?? [];
      labeled.push(entry);
      byLabel.set(labelKey, labeled);
      if (!alias) continue;
      const aliasKey = lookupKey(alias);
      const candidates = byAlias.get(aliasKey) ?? new Set<string>();
      candidates.add(label);
      byAlias.set(aliasKey, candidates);
    }
  }
}

for (const [alias, labels] of byAlias) {
  if (labels.size !== 1 || byLabel.has(alias)) continue;
  const [label] = labels;
  const key = lookupKey(label);
  const aliases = aliasesByLabel.get(key) ?? [];
  aliases.push(alias);
  aliasesByLabel.set(key, aliases);
}

export function javDbTagLabel(tag: string) {
  const key = lookupKey(tag);
  const entries = byLabel.get(key);
  if (entries?.length) return entries[0].label;
  const labels = byAlias.get(key);
  if (labels?.size === 1) return labels.values().next().value;
}

export const javDbTagAliases = (tag: string): readonly string[] => aliasesByLabel.get(lookupKey(tag)) ?? [];
export const javDbTagByKey = (key: string) => byKey.get(key);

export function javDbTagGroupsFor(tag: string, section: DirectoryTag['section']): string[] {
  const key = lookupKey(javDbTagLabel(tag) ?? tag);
  return [...new Set(byLabel.get(key)?.filter(entry => entry.section === section).map(entry => entry.group) ?? [])];
}

export function javDbTagDirectoriesFor(section: DirectoryTag['section']) {
  return catalogs.filter(catalog => catalog.section === section).map(({ id, name }) => ({
    name,
    groups: snapshot.catalogs[id].filter(group => !filterOnly.has(group.code)).map(group => ({
      name: simplifyAdultTag(group.name),
      tags: group.tags.map(([, label]) => simplifyAdultTag(label)),
    })),
  }));
}

export function javDbTagFromLink(href: string | undefined) {
  if (!href) return;
  const url = URL.parse(href, origin);
  if (!url || url.origin !== origin) return;
  const path = /^\/tags(?:\/(uncensored|western|fc2|anime))?\/?$/.exec(url.pathname);
  if (!path) return;
  const matches = [...url.searchParams].flatMap(([group, id]) => {
    const entry = byKey.get([path[1] || 'censored', group, id].join(':'));
    return entry ? [entry] : [];
  });
  return matches.length === 1 ? matches[0] : undefined;
}
