import type { BookChapter, BookContentType, ComicPage, LibraryBook } from './types';
export interface LibraryCacheRecord {
  id: string; bookKey: string; bookId: string; name: string; author: string; cover: string; sourceName: string;
  kind: BookContentType; type: 'text' | 'toc' | 'pages' | 'image'; bytes: number; savedAt: number; accessedAt: number;
}
export interface LibraryCacheBody { id: string; value: string | Blob | BookChapter[] | ComicPage[] }
export interface LibraryCacheSettings { kind: BookContentType; enabled: boolean; maxBytes: number; epoch: number }
export interface LibraryDownload {
  id: string; book: LibraryBook; chapters: BookChapter[]; fingerprint: string; filename: string;
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
  done: number; pages: number; bytes: number; current: string; error?: string; createdAt: number; updatedAt: number;
  receipt?: string;
}
