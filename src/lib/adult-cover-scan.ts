import { coverDistance, readAdultCoverSignature, type AdultCoverCandidate, type CoverSignature } from './adult-cover-match';
import { indexedAdultSourcePages } from './adult-cover-source-index';
import type { AdultMediaSection } from './adult-catalog';
import type { SearchResponse, SearchResultItem, SourceConfig } from './types';

const CONCURRENT_COVERS = 6;
const QUICK_BATCH = 12;
const COVERS_PER_ROUND = 36;
const CATALOGS_PER_ROUND = 3;
const ROUNDS_PER_SEARCH = 2;

type Cursor = {
  source: SourceConfig;
  page: number;
  finished: boolean;
  issue?: 'failed' | 'repeated';
  pageKeys: Set<string>;
  pending: SearchResultItem[];
};

export type AdultCoverScanProgress = {
  checked: number;
  failed: number;
  sources: { key: string; name: string; pages: number; issue?: Cursor['issue'] }[];
  candidates: AdultCoverCandidate[];
  more: boolean;
  noReference: boolean;
};

export class AdultCoverScan {
  private readonly cursors: Cursor[];
  private readonly seen = new Set<string>();
  private readonly compared = new Set<string>();
  private readonly indexPages = new Map<string, number>();
  private readonly matches = new Map<string, AdultCoverCandidate>();
  private checked = 0;
  private failed = 0;
  private missingReference = false;
  private nextImageSource = 0;
  private nextCatalogSource = 0;
  private seeded = false;

  constructor(
    private readonly section: AdultMediaSection,
    private readonly cover: string | undefined,
    sources: SourceConfig[],
    private readonly loadPage: (source: SourceConfig, page: number, signal: AbortSignal) => Promise<SearchResponse>,
    private readonly eligible: (items: SearchResultItem[]) => SearchResultItem[],
  ) {
    this.cursors = sources.map(source => ({ source, page: 1, finished: false, pending: [], pageKeys: new Set() }));
  }

  add(items: SearchResultItem[]) {
    const byKey = new Map(this.cursors.map(cursor => [cursor.source.key, cursor]));
    for (const item of this.eligible(items)) {
      if (!item.pic && !item.cmsMetadata?.alternateCover) continue;
      const key = this.key(item);
      const cursor = byKey.get(item.sourceKey);
      if (!cursor || this.compared.has(key) || this.seen.has(key)) continue;
      this.seen.add(key);
      cursor.pending.push(item);
    }
  }

  progress(): AdultCoverScanProgress {
    return {
      checked: this.checked,
      failed: this.failed,
      sources: this.cursors.map(({ source, page, issue }) => ({ key: source.key, name: source.name, pages: page - 1, issue })),
      candidates: [...this.matches.values()].sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity)).slice(0, 16),
      more: !this.missingReference && this.cursors.some(cursor => !cursor.finished || cursor.pending.length),
      noReference: this.missingReference,
    };
  }

  async scan(signal: AbortSignal, publish: (progress: AdultCoverScanProgress) => void = () => {}, scope: 'index' | 'all' = 'all') {
    signal.throwIfAborted();
    const reference = await readAdultCoverSignature(this.section, this.cover, signal, this.missingReference);
    if (!reference) {
      this.missingReference = true;
      publish(this.progress());
      return;
    }
    this.missingReference = false;
    const firstPass = !this.seeded;
    this.seeded = true;
    const before = this.matches.size;
    await this.compareIndex(reference, signal, publish);
    if (scope === 'index' || this.matches.size > before) return;
    if (firstPass) {
      await this.compare(reference, QUICK_BATCH, signal, publish);
      if (this.matches.size > before) return;
    }
    for (let round = 0; round < ROUNDS_PER_SEARCH && this.progress().more; round++) {
      const checkedBefore = this.checked;
      const pagesBefore = this.cursors.reduce((total, cursor) => total + cursor.page, 0);
      await this.scanRound(reference, signal, publish);
      const pagesAfter = this.cursors.reduce((total, cursor) => total + cursor.page, 0);
      if (this.matches.size > before || (this.checked === checkedBefore && pagesAfter === pagesBefore)) return;
    }
  }

  private async compareIndex(reference: CoverSignature, signal: AbortSignal, onProgress: (progress: AdultCoverScanProgress) => void) {
    if (typeof window === 'undefined' || !window.libreTVDesktop) return;
    const cursors = new Map(this.cursors.map(cursor => [cursor.source.key, cursor]));
    for await (const { source, page, entries, hasMore } of indexedAdultSourcePages(this.section, this.cursors.map(cursor => cursor.source), signal, true)) {
      const cursor = cursors.get(source.key)!;
      if ((this.indexPages.get(source.key) ?? 0) >= page) continue;
      this.indexPages.set(source.key, page);
      const signatures = new Map(entries.map(entry => [this.key(entry.item), entry.signatures]));
      for (const item of this.eligible(entries.map(entry => entry.item))) {
        if (!item.pic && !item.cmsMetadata?.alternateCover) continue;
        const key = this.key(item);
        if (this.compared.has(key)) continue;
        this.record(reference, item, signatures.get(key) ?? []);
      }
      cursor.pending = cursor.pending.filter(item => !this.compared.has(this.key(item)));
      if (page >= cursor.page) {
        cursor.page = page + 1;
        cursor.issue = undefined;
        cursor.finished = !hasMore;
      }
      if (page % 8 === 0 || !hasMore) onProgress(this.progress());
    }
    onProgress(this.progress());
  }

  private record(reference: CoverSignature, item: SearchResultItem, signatures: CoverSignature[]) {
    this.compared.add(this.key(item));
    this.checked++;
    if (!signatures.length) { this.failed++; return; }
    const distance = Math.min(...signatures.map(signature => coverDistance(reference, signature)));
    if (distance <= 8) this.matches.set(JSON.stringify([item.sourceKey, item.vodId]), { item, similar: true, distance });
  }

  private async scanRound(reference: NonNullable<Awaited<ReturnType<typeof readAdultCoverSignature>>>,
    signal: AbortSignal, onProgress: (progress: AdultCoverScanProgress) => void) {
    const pages: Cursor[] = [];
    for (let index = 0; index < this.cursors.length && pages.length < CATALOGS_PER_ROUND; index++) {
      const cursor = this.cursors[(this.nextCatalogSource + index) % this.cursors.length];
      if (!cursor.finished && cursor.pending.length < CONCURRENT_COVERS) pages.push(cursor);
    }
    const last = pages.at(-1);
    if (last) this.nextCatalogSource = (this.cursors.indexOf(last) + 1) % this.cursors.length;
    const inFlight = new Set<Promise<void>>();
    for (const cursor of pages) {
      const request = this.readPage(cursor, signal, onProgress).finally(() => inFlight.delete(request));
      inFlight.add(request);
    }
    try {
      await this.compare(reference, COVERS_PER_ROUND, signal, onProgress, inFlight);
    } finally {
      await Promise.all(inFlight);
    }
  }

  private async readPage(cursor: Cursor, signal: AbortSignal, onProgress: (progress: AdultCoverScanProgress) => void) {
    try {
      const payload = await this.loadPage(cursor.source, cursor.page, signal);
      signal.throwIfAborted();
      this.add(payload.list);
      if (payload.failures.length) {
        cursor.issue = 'failed';
      } else {
        const pageKey = JSON.stringify(payload.list.map(item => item.vodId).sort());
        const repeated = !!payload.hasMore && cursor.pageKeys.has(pageKey);
        cursor.pageKeys.add(pageKey);
        cursor.page++;
        cursor.issue = repeated ? 'repeated' : undefined;
        cursor.finished = repeated || !payload.hasMore;
      }
    } catch {
      if (!signal.aborted) cursor.issue = 'failed';
    }
    if (!signal.aborted) onProgress(this.progress());
  }

  private key(item: SearchResultItem) {
    return JSON.stringify([item.sourceKey, item.vodId, item.pic, item.cmsMetadata?.alternateCover]);
  }

  private takeBatch(max: number, budget: Map<Cursor, number>) {
    const batch: { cursor: Cursor; item: SearchResultItem }[] = [];
    if (!this.cursors.length) return batch;
    let skips = 0;
    while (batch.length < max && skips < this.cursors.length) {
      const cursor = this.cursors[this.nextImageSource];
      this.nextImageSource = (this.nextImageSource + 1) % this.cursors.length;
      const remaining = budget.get(cursor) ?? 0;
      const item = remaining > 0 ? cursor.pending.shift() : undefined;
      if (item) {
        batch.push({ cursor, item });
        budget.set(cursor, remaining - 1);
        skips = 0;
      } else skips++;
    }
    return batch;
  }

  private async compare(reference: NonNullable<Awaited<ReturnType<typeof readAdultCoverSignature>>>, limit: number,
    signal: AbortSignal, onProgress: (progress: AdultCoverScanProgress) => void, pages = new Set<Promise<void>>()) {
    const active = this.cursors.filter(cursor => cursor.pending.length || !cursor.finished);
    const perSource = Math.max(1, Math.ceil(limit / Math.max(1, active.length)));
    const budget = new Map(active.map(cursor => [cursor, perSource]));
    let checked = 0;
    while (checked < limit) {
      signal.throwIfAborted();
      const batch = this.takeBatch(Math.min(CONCURRENT_COVERS, limit - checked), budget);
      if (!batch.length) {
        if (!pages.size) return;
        await Promise.race(pages);
        continue;
      }
      checked += batch.length;
      const shared = new Map<string, ReturnType<typeof readAdultCoverSignature>>();
      const read = (cover: string) => {
        const running = shared.get(cover);
        if (running) return running;
        const signature = readAdultCoverSignature(this.section, cover, signal, false, true);
        shared.set(cover, signature);
        return signature;
      };
      await Promise.all(batch.map(async ({ cursor, item }) => {
        try {
          const primary = item.pic || item.cmsMetadata?.alternateCover;
          const alternate = item.cmsMetadata?.alternateCover;
          const first = primary ? await read(primary) : undefined;
          const signature = first ?? (alternate && alternate !== primary ? await read(alternate) : undefined);
          signal.throwIfAborted();
          this.record(reference, item, signature ? [signature] : []);
        } catch {
          if (signal.aborted) cursor.pending.unshift(item);
          else { this.checked++; this.failed++; }
        }
      }));
      if (!signal.aborted) onProgress(this.progress());
    }
  }
}
