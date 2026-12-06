import type { AdultSection } from './adult-catalog';
import type { AdultFavorite, AdultViewing, listAdultMetadataBindings } from './adult-library';
import type { AnimePlaybackLink } from './adult-anime-links';
import type { SearchResultItem, SourceConfig } from './types';

export interface LanServerOptions { port: number; autoStart: boolean; password?: string; showAdultPage?: boolean }
export interface LanServerStatus { running: boolean; port: number; autoStart: boolean; passwordRequired: boolean; showAdultPage: boolean; urls: string[]; localUrl: string; error: string }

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
  | { part: 'history'; change: LanAdultHistoryChange };
export type LanAdultHistoryResult = { entry?: AdultViewing };
export type LanAdultResponse = LanAdultLibrary | LanAdultCatalog | LanAdultHistoryResult;
