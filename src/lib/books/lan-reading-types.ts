import type { BookProgress, BookSource, LibraryBook, SavedBook } from './types';

export interface LanReadingLibrary {
  books: SavedBook[];
  sources: BookSource[];
}

export type LanReadingChange =
  | { action: 'follow'; book: LibraryBook; followed: boolean }
  | { action: 'shelf'; book: LibraryBook; onShelf: boolean; removeFromFollows?: boolean }
  | { action: 'dismiss'; book: LibraryBook }
  | { action: 'open'; book: LibraryBook; progress?: BookProgress; expected?: SavedBook }
  | { action: 'progress'; book: Pick<LibraryBook, 'id' | 'sourceId' | 'bookUrl'>; progress: BookProgress }
  | { action: 'switch'; book: LibraryBook; progress: BookProgress; expected: SavedBook }
  | { action: 'check' };

export type LanReadingRequest =
  | { part: 'reading' }
  | { part: 'reading-source'; sourceId: string }
  | { part: 'reading-change'; change: unknown };

export type LanReadingResult = { book?: SavedBook; checking?: true; error?: string };
export type LanReadingResponse = LanReadingLibrary | { source?: BookSource } | LanReadingResult;
