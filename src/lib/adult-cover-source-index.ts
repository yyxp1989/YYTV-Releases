import { waitForCoverWork } from './adult-cover-task';
import Dexie, { type Table } from 'dexie';
import { adultAnimeTitles, adultMovieTitles } from './adult-playback-title-match';
import { readAdultCoverSignature, type CoverSignature } from './adult-cover-match';
import type { AdultMediaSection } from './adult-catalog';
import { ADULT_METADATA_COVER_PREFIX } from './artwork-url';
import { belongsToHSection } from './adult-source-policy';
import { sourceIdentity } from './source-policy';
import type { SearchResponse, SearchResultItem, SourceConfig } from './types';

const INDEX_AGE = 7 * 86_400_000;
const RETRY_DELAY = 60 * 60_000;
const COVER_CONCURRENCY = 3;
const PAGE_PAUSE_MS = 250;
const PAGES_PER_READ = 8;
type IndexEntry = { item: SearchResultItem; titles: string[] };
type SourcePage = { scope: string; page: number; savedAt: number; entries: IndexEntry[]; hasMore: boolean; pageKey: string; retryAt?: number };
type CoverPage = Pick<SourcePage, 'scope' | 'page' | 'savedAt'> & { signatures: CoverSignature[][] };
type LoadPage = (source: SourceConfig, page: number, signal: AbortSignal) => Promise<SearchResponse>;

function sourceIndex(section: AdultMediaSection) {
  const index = new Dexie(`yytv-h-${section}-source-index`) as Dexie & {
    pages: Table<SourcePage, [string, number]>;
    covers: Table<CoverPage, [string, number]>;
  };
  index.version(1).stores({ pages: '[scope+page],savedAt', covers: '[scope+page]' });
  return index;
}
const indexes = { anime: sourceIndex('anime'), movie: sourceIndex('movie') };

function sourceCoverUrl(cover?: string) {
  if (cover?.startsWith(ADULT_METADATA_COVER_PREFIX)) {
    return new URLSearchParams(cover.slice(cover.indexOf('?') + 1)).get('cover') ?? undefined;
  }
  return cover && /^https?:\/\//i.test(cover) ? cover : undefined;
}

export async function adultSourceCoverStorage(section: AdultMediaSection, sources: SourceConfig[],
  files: { id: string; bytes: number }[], signal: AbortSignal, rankCovers: (string | undefined)[] = []) {
  const index = indexes[section].pages;
  const inventory = new Map(files.map(file => [file.id, file.bytes]));
  const owners = new Map(sources.map(source => [sourceIdentity(source.url), { name: source.name, ids: new Set<string>() }]));
  const assigned = new Set<string>();
  const shared = new Set<string>();
  const hashes = new Map<string, Promise<string>>();
  const encoder = new TextEncoder();
  const hash = (url: string) => {
    const saved = hashes.get(url);
    if (saved) return saved;
    const digest = crypto.subtle.digest('SHA-256', encoder.encode(url)).then(bytes =>
      Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join(''));
    hashes.set(url, digest);
    return digest;
  };

  let after: [string, number] | undefined;
  while (inventory.size) {
    signal.throwIfAborted();
    const pages = await (after ? index.where('[scope+page]').above(after) : index.orderBy('[scope+page]')).limit(PAGES_PER_READ).toArray();
    if (!pages.length) break;
    for (const { scope, page, entries } of pages) {
      after = [scope, page];
      const [url] = JSON.parse(scope) as [string];
      const key = sourceIdentity(url);
      const owner = owners.get(key) ?? { name: entries.find(entry => entry.item.sourceName)?.item.sourceName, ids: new Set<string>() };
      if (!owner.name) continue;
      const urls = new Set(entries.flatMap(({ item }) => [sourceCoverUrl(item.pic), sourceCoverUrl(item.cmsMetadata?.alternateCover)]
        .filter((cover): cover is string => !!cover)));
      for (const id of await Promise.all([...urls].map(hash))) {
        if (!inventory.has(id) || owner.ids.has(id)) continue;
        owner.ids.add(id);
        if (assigned.has(id)) shared.add(id);
        assigned.add(id);
      }
      if (owner.ids.size) owners.set(key, { name: owner.name, ids: owner.ids });
    }
  }
  signal.throwIfAborted();

  const rankUrls = new Set(rankCovers.flatMap(cover => sourceCoverUrl(cover) ?? []));
  const rankIds = (await Promise.all([...rankUrls].map(hash))).filter(id => inventory.has(id));
  for (const id of rankIds) {
    if (assigned.has(id)) shared.add(id);
    assigned.add(id);
  }
  const size = (ids: Iterable<string>) => {
    let bytes = 0;
    for (const id of ids) bytes += inventory.get(id) ?? 0;
    return bytes;
  };
  const group = (ids: string[]) => ({ count: ids.length, bytes: size(ids), clearable: ids.filter(id => !shared.has(id)) });
  const unassigned = [...inventory.keys()].filter(id => !assigned.has(id));
  return { count: inventory.size, bytes: size(inventory.keys()), shared: shared.size,
    sources: [...owners].map(([key, { name, ids }]) => ({ key, name, ...group([...ids]) })),
    ranking: group(rankIds), unassigned: group(unassigned) };
}

function scopeOf(source: SourceConfig, section: AdultMediaSection) {
  const config = source.hCatalogs?.[section];
  return JSON.stringify([source.url, [...config?.ids ?? []].sort(), [...config?.names ?? []].sort()]);
}

function currentSource(item: SearchResultItem, source: SourceConfig) {
  return { ...item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url };
}

export async function* indexedAdultSourcePages(section: AdultMediaSection, sources: SourceConfig[], signal: AbortSignal, readCovers = false) {
  const index = indexes[section];
  const expires = Date.now() - INDEX_AGE;
  sourcesLoop: for (const source of sources) {
    const scope = scopeOf(source, section);
    let page = 1;
    for (;;) {
      signal.throwIfAborted();
      const pages = await waitForCoverWork(index.pages.where('[scope+page]').between([scope, page], [scope, Dexie.maxKey], true, true)
        .limit(PAGES_PER_READ).toArray().catch(() => []), signal);
      signal.throwIfAborted();
      const fingerprints = readCovers && pages.length
        ? await waitForCoverWork(index.covers.bulkGet(pages.map(saved => [scope, saved.page])).catch(() => []), signal)
        : [];
      signal.throwIfAborted();
      for (const [position, saved] of pages.entries()) {
        if (saved.page !== page || saved.savedAt <= expires) continue sourcesLoop;
        page++;
        const covers = fingerprints[position];
        yield { source, page: saved.page, hasMore: saved.hasMore,
          entries: saved.entries.map((entry, position) => ({ ...entry, item: currentSource(entry.item, source),
            signatures: covers?.savedAt === saved.savedAt ? covers.signatures[position] ?? [] : [] })) };
        if (!saved.hasMore) continue sourcesLoop;
      }
      if (pages.length < PAGES_PER_READ) break;
    }
  }
}

async function indexEntries(section: AdultMediaSection, items: SearchResultItem[], signal: AbortSignal) {
  const titleKeys = section === 'anime' ? adultAnimeTitles : adultMovieTitles;
  const entries: IndexEntry[] = [];
  const signatures: CoverSignature[][] = [];
  let missing = false;
  const images = new Map<string, ReturnType<typeof readAdultCoverSignature>>();
  const read = (cover: string) => {
    const saved = images.get(cover);
    if (saved) return saved;
    const task = readAdultCoverSignature(section, cover, signal, false, true);
    images.set(cover, task);
    return task;
  };
  for (let start = 0; start < items.length; start += COVER_CONCURRENCY) {
    signal.throwIfAborted();
    const batch = await Promise.all(items.slice(start, start + COVER_CONCURRENCY).map(async item => {
      const covers = [...new Set([item.pic, item.cmsMetadata?.alternateCover].filter((cover): cover is string => !!cover))];
      const available: CoverSignature[] = [];
      for (const cover of covers) {
        const signature = await read(cover);
        if (signature) available.push(signature);
        else missing = true;
      }
      return { item: { ...item, desc: undefined }, available, titles: titleKeys(item.name, item.cmsMetadata?.alternateTitle) };
    }));
    for (const { item, titles, available } of batch) {
      entries.push({ item, titles });
      signatures.push(available);
    }
  }
  return { entries, signatures, retryAt: missing ? Date.now() + RETRY_DELAY : undefined };
}

async function savePage(index: ReturnType<typeof sourceIndex>, page: SourcePage, signatures: CoverSignature[][]) {
  const { scope, page: number, savedAt } = page;
  await index.transaction('rw', index.pages, index.covers, async () => {
    await index.pages.put(page);
    await index.covers.put({ scope, page: number, savedAt, signatures });
  });
  return page;
}

export async function warmAdultSourceIndex(section: AdultMediaSection, sources: SourceConfig[], loadPage: LoadPage, signal: AbortSignal) {
  const index = indexes[section];
  const expires = Date.now() - INDEX_AGE;
  await index.transaction('rw', index.pages, index.covers, async () => {
    const expired = await index.pages.where('savedAt').belowOrEqual(expires).primaryKeys();
    await index.pages.bulkDelete(expired);
    await index.covers.bulkDelete(expired);
  });
  const cursors = sources.map(source => ({ source, scope: scopeOf(source, section), page: 1, empty: 0, seen: new Set<string>() }));
  while (cursors.length) {
    signal.throwIfAborted();
    const cursor = cursors.shift()!;
    const { source, scope, page, seen } = cursor;
    let saved = await index.pages.get([scope, page]);
    if (!saved || saved.savedAt <= expires) {
      const data = await loadPage(source, page, signal).catch(() => undefined);
      signal.throwIfAborted();
      if (!data || data.failures.length) continue;
      const rows = data.list.filter(item => item.vodId && item.name && belongsToHSection(item, source, section));
      const pageKey = JSON.stringify(rows.map(item => item.vodId).sort());
      const repeated = rows.length > 0 && seen.has(pageKey);
      if (!repeated && !rows.length && cursor.empty >= 3 && data.hasMore) continue;
      const { entries, signatures, retryAt } = await indexEntries(section, repeated ? [] : rows, signal);
      signal.throwIfAborted();
      saved = await savePage(index, { scope, page, entries, pageKey, hasMore: !!data.hasMore && !repeated, savedAt: Date.now(), retryAt }, signatures);
      // Give foreground browsing room while the source cache fills.
      await new Promise(resolve => setTimeout(resolve, PAGE_PAUSE_MS));
    } else if (saved.retryAt && saved.retryAt <= Date.now()) {
      const { entries, signatures, retryAt } = await indexEntries(section, saved.entries.map(entry => entry.item), signal);
      signal.throwIfAborted();
      saved = await savePage(index, { ...saved, entries, retryAt }, signatures);
    }
    seen.add(saved.pageKey);
    if (saved.hasMore) cursors.push({ ...cursor, page: page + 1, empty: saved.entries.length ? 0 : cursor.empty + 1 });
  }
}
