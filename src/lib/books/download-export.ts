import type { BookChapter, BookSource, LibraryBook } from './types';
import { isComicBook } from './comics';
import { readComicImage, readComicPages, readText } from './local-cache';
export interface LibraryExportTarget {
  write(data: Uint8Array): Promise<void>;
  writeComicPage?(name: string, image: Blob): Promise<void>;
}
export function safeLibraryFilename(value: string) { return value.replace(/[\x00-\x1f/\\:*?"<>|]/g, '_').slice(0, 100).trim() || '未命名'; }
export function imageExtension(type: string): string {
  const types: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp' };
  const ext = types[type.toLowerCase().split(';')[0]]; if (!ext) throw Error('漫画图片格式不支持导出'); return ext;
}

async function legacyComicArchive(target: LibraryExportTarget, signal: AbortSignal) {
  const { ZipWriter, BlobReader } = await import('@zip.js/zip.js');
  const stream = new WritableStream<Uint8Array>({ write: bytes => target.write(bytes) });
  const zip = new ZipWriter(stream, { level: 0, useWebWorkers: false, zip64: true });
  return { write: (name: string, image: Blob) => zip.add(name, new BlobReader(image), { signal }), close: () => zip.close() };
}
/** Sequential, back-pressured output: never aggregate a book/CBZ in renderer memory. */
export async function exportReadingFile(source: BookSource, book: LibraryBook, chapters: BookChapter[], target: LibraryExportTarget, signal: AbortSignal, progress: (done: number, pages: number, current: string) => Promise<void>) {
  const encoder = new TextEncoder(); let pages = 0;
  if (!chapters.length) throw Error('请选择下载章节');
  if (!isComicBook(book)) {
    await target.write(encoder.encode(`\uFEFF${book.name}\r\n${book.author}\r\n\r\n`));
    for (let i = 0; i < chapters.length; i++) {
      signal.throwIfAborted(); await progress(i, 0, chapters[i].title);
      const body = await readText(source, book, chapters[i], signal); if (!body.trim()) throw Error(`正文为空：${chapters[i].title}`);
      await target.write(encoder.encode(`${chapters[i].title}\r\n\r\n${body.replace(/\r?\n/g, '\r\n')}\r\n\r\n`)); await progress(i + 1, 0, chapters[i].title);
    }
    return;
  }
  const zip = target.writeComicPage ? undefined : await legacyComicArchive(target, signal);
  for (let i = 0; i < chapters.length; i++) {
    signal.throwIfAborted(); const chapter = chapters[i]; await progress(i, pages, chapter.title);
    const images = await readComicPages(source, book, chapter, signal); if (!images.length) throw Error(`章节图片为空：${chapter.title}`);
    for (let j = 0; j < images.length; j++) {
      signal.throwIfAborted(); const blob = await readComicImage(source, book, chapter, images[j], signal);
      const name = `${String(i + 1).padStart(5, '0')}-${safeLibraryFilename(chapter.title)}/${String(j + 1).padStart(5, '0')}.${imageExtension(blob.type)}`;
      if (target.writeComicPage) await target.writeComicPage(name, blob);
      else await zip?.write(name, blob);
      pages++; await progress(i, pages, `${chapter.title} · ${j + 1}/${images.length} 页`);
    }
    await progress(i + 1, pages, chapter.title);
  }
  signal.throwIfAborted(); await zip?.close();
}
