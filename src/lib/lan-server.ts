import categoryLabels from '../../desktop/lan-categories.json';
import type { AdultSection } from './adult-catalog';
import type { AdultFavorite, AdultViewing, listAdultMetadataBindings } from './adult-library';
import type { AnimePlaybackLink } from './adult-anime-links';
import type { SearchResultItem, SourceConfig } from './types';
import type { LanReadingRequest, LanReadingResponse } from './books/lan-reading-types';

export type LanCategory = keyof typeof categoryLabels;
export const LAN_CATEGORY_OPTIONS = Object.entries(categoryLabels) as [LanCategory, string][];

export interface LanServerOptions { port: number; autoStart: boolean; password?: string; categories?: LanCategory[]; showAdultPage?: boolean }
export interface LanServerStatus { running: boolean; port: number; autoStart: boolean; passwordRequired: boolean; showAdultPage: boolean; categories: LanCategory[]; urls: string[]; localUrl: string; error: string }

export interface LanAdultLibrary {
  sources: SourceConfig[];
  favorites: AdultFavorite[];
  history: AdultViewing[];
  animeLinks: [string, AnimePlaybackLink[]][];
}

export interface LanAdultFavoriteChange {
  item: SearchResultItem;
  section: AdultSection;
  ids: string[];
  selected: boolean;
}

type CatalogRow = Awaited<ReturnType<typeof listAdultMetadataBindings>>[number];
export type LanAdultCatalog = { movie: CatalogRow[]; anime: CatalogRow[] };

export type LanAdultHistoryChange = { entry: AdultViewing } | { remove: string };
export type LanAdultRequest =
  | { part: 'library'; change?: LanAdultFavoriteChange }
  | { part: 'catalog' }
  | { part: 'vod-sources' }
  | { part: 'history'; change: LanAdultHistoryChange };
export type LanAdultHistoryResult = { entry?: AdultViewing };
export type LanVodSources = { sources: SourceConfig[] };
export type LanAdultResponse = LanAdultLibrary | LanAdultCatalog | LanAdultHistoryResult | LanVodSources;
// Desktop IPC only. The authenticated LAN bridge has its own explicit allowlist.
export type BookshelfRequest = { part: 'local-bookshelf'; action: 'list' | 'detail' | 'chapters' | 'content'; id?: string; index?: number };
export type BookshelfResponse = { status: number; data?: unknown; reason?: string };
export type LanDataRequest = BookshelfRequest | LanAdultRequest | LanReadingRequest;
export type LanDataResponse = BookshelfResponse | LanAdultResponse | LanReadingResponse;
