import Dexie, { type Table } from 'dexie';
import { javDbAnimeRankEntries, type ProfessionalRankBoard } from './adult-professional-rankings';

type JavDbChain = 'web' | 'app';
type IndexedAnimePage = { chain: JavDbChain; page: number; savedAt: number; board: ProfessionalRankBoard };
const PAGE_AGE = 30 * 86_400_000;
const FIRST_PAGE_AGE = 60 * 60_000;

const index = new Dexie('yytv-h-javdb-anime-index') as Dexie & {
  pages: Table<IndexedAnimePage, [JavDbChain, number]>;
};
index.version(1).stores({ pages: '[chain+page],savedAt' });

export async function indexedJavDbAnimePage(chain: JavDbChain, page: number,
  load: () => Promise<ProfessionalRankBoard>, signal: AbortSignal) {
  if (typeof window === 'undefined' || !window.libreTVDesktop) return load();
  const cached = await index.pages.get([chain, page]).catch(() => undefined);
  signal.throwIfAborted();
  if (cached && Date.now() - cached.savedAt < (page === 1 ? FIRST_PAGE_AGE : PAGE_AGE)) return cached.board;

  const board = await load();
  signal.throwIfAborted();
  const savedAt = Date.now();
  await index.transaction('rw', index.pages, async () => {
    if (page === 1) await index.pages.where('savedAt').belowOrEqual(savedAt - PAGE_AGE).delete();
    await index.pages.put({ chain, page, savedAt, board });
  }).catch(() => {});
  return board;
}

export async function indexedJavDbAnimeEntries(chain: JavDbChain) {
  if (typeof window === 'undefined' || !window.libreTVDesktop) return [];
  const rows = await index.pages.where('[chain+page]').between([chain, 1], [chain, Dexie.maxKey], true, true)
    .and(row => row.savedAt > Date.now() - PAGE_AGE).toArray().catch(() => []);
  return javDbAnimeRankEntries(rows.map(({ board, page }) => ({
    ...board, entries: board.entries.map(entry => ({ ...entry, page })),
  })));
}

export function clearJavDbAnimeIndex() {
  return index.pages.clear();
}
