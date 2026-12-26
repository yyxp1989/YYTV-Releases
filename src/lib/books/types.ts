export interface BookRule { [key: string]: unknown }
/** Keep original Legado fields, including scripts, intact across import/export. */
export interface BookSource {
  id: string;
  bookSourceUrl: string;
  bookSourceName: string;
  bookSourceGroup?: string;
  bookSourceType?: number;
  enabled: boolean;
  preferred?: boolean;
  shared?: { canExplore: boolean };
  enabledExplore?: boolean;
  searchUrl?: string;
  exploreUrl?: string;
  header?: string;
  jsLib?: string;
  ruleSearch?: BookRule;
  ruleExplore?: BookRule;
  ruleBookInfo?: BookRule;
  ruleToc?: BookRule;
  ruleContent?: BookRule;
  [key: string]: unknown;
}
export interface BookLocation { sourceId: string; sourceName: string; bookUrl: string }
export type BookCatalogProvider = 'qidian' | 'fanqie' | 'zongheng' | 'jinjiang' | 'douban' | 'manhuagui' | 'qqcomic' | 'mangadex' | 'dc';
export interface BookCatalogRef {
  provider: BookCatalogProvider; itemId: string; kind: 'web' | 'publication' | 'comic'; url: string;
  isbn?: string; translator?: string; publisher?: string; publishedAt?: string; rating?: number;
  rank?: number; metric?: string;
}
export type BookContentType = 'text' | 'comic';
export interface ComicPage { url: string; referer: string; headers?: Record<string, string> }
export interface LibraryBook extends BookLocation {
  contentType?: BookContentType;
  id: string;
  name: string;
  author: string;
  cover: string;
  intro: string;
  kind: string;
  wordCount: string;
  latestChapter: string;
  status?: 'ongoing' | 'completed';
  tocUrl?: string;
  alternatives?: BookLocation[];
  catalog?: BookCatalogRef;
  isbn?: string;
  translator?: string;
  publisher?: string;
}
export interface BookChapter { title: string; url: string; index: number; volume?: boolean }
export interface BookProgress { chapterUrl: string; chapterTitle: string; chapterIndex: number; offset: number; characterOffset?: number; pageIndex?: number; pageOffset?: number; updatedAt: number }
export interface SavedBook extends LibraryBook {
  followed: boolean;
  onShelf?: boolean;
  shelvedAt?: number;
  updateAttemptAt?: number;
  addedAt: number;
  updatedAt: number;
  checkedAt?: number;
  checkError?: string;
  unread?: boolean;
  dismissedAt?: number;
  progress?: BookProgress;
}
export interface ReaderPreferences { theme: 'night' | 'paper' | 'light'; fontSize: number; lineHeight: number; width: number; font: 'sans' | 'serif'; mode?: 'paged' | 'scroll'; comicMode?: 'single' | 'double' | 'scroll'; comicDirection?: 'ltr' | 'rtl'; comicZoom?: number }
export const DEFAULT_READER_PREFERENCES: ReaderPreferences = { theme: 'night', fontSize: 22, lineHeight: 1.8, width: 840, font: 'serif', mode: 'paged' };
export interface BookSourceGroup { id: string; kind: 'subscription' | 'individual'; name: string; sourceIds: string[]; excludedSourceIds?: string[]; acceptedSourceIds?: string[]; url?: string; createdAt: number; updatedAt: number; fetchedAt?: number }
export interface LibraryBackup { sources: BookSource[]; books: SavedBook[]; preferences?: ReaderPreferences; sourceGroups?: BookSourceGroup[] }
export interface ExploreCategory { title: string; url: string }
export type BookProbeStatus = 'ready' | 'partial' | 'empty' | 'failed' | 'incompatible' | 'access';
export type BookProbeStage = 'prepare' | 'search' | 'explore' | 'detail' | 'metadata' | 'cover' | 'chapters' | 'content';
export type BookProbeCode = 'timeout' | 'network' | 'http' | 'blocked' | 'challenge' | 'login' | 'verification' | 'rate_limit' | 'dns' | 'tls' | 'rule' | 'unsupported' | 'syntax' | 'execution' | 'limit' | 'empty';
export interface BookProbeStep { stage: BookProbeStage; status: 'ok' | 'empty' | 'skipped' | 'error'; ms: number; message: string; code?: BookProbeCode }
export interface BookSourceHealth { sourceId: string; fingerprint: string; status: BookProbeStatus; checkedAt: number; ms: number; steps: BookProbeStep[]; verification?: { expiresAt: number; automatic?: import('./verification-reason').BookAutomaticVerification }; bookName?: string; chapterCount?: number; characterCount?: number; imageCount?: number; metadata?: { author: boolean; cover: boolean; intro: boolean; coverReachable?: boolean } }
