import { expect, it, vi } from 'vitest';
import { exportReadingFile, imageExtension, safeLibraryFilename } from './download-export';
import type { BookSource, LibraryBook } from './types';
import { readText, readComicImage, readComicPages } from './local-cache';
vi.mock('./local-cache', () => ({ readText: vi.fn(), readComicPages: vi.fn(), readComicImage: vi.fn() }));
const book = { name: '原创导出', author: 'YY' } as LibraryBook, source = {} as BookSource;
const chapters = [1, 2].map(n => ({ title: `第${n}章`, url: `https://export.example/${n}`, index: n - 1 }));
it('exports ordered UTF-8 text with book identity and chapter headings', async () => {
  vi.mocked(readText).mockImplementation(async (_s, _b, c) => `正文 ${c.index + 1}`); const chunks: Uint8Array[] = [], progress: number[] = [];
  await exportReadingFile(source, book, chapters, { write: async data => { chunks.push(data); } }, new AbortController().signal, async n => { progress.push(n); });
  const text = Buffer.concat(chunks).toString('utf8'); expect(text).toContain('原创导出\r\nYY'); expect(text.indexOf('第1章')).toBeLessThan(text.indexOf('第2章')); expect(progress.at(-1)).toBe(2);
});
it('streams a real CBZ with ordered chapter/page names and original image formats', async () => {
  vi.mocked(readComicPages).mockResolvedValue([{ url: 'https://export.example/image', referer: 'https://export.example' }]);
  vi.mocked(readComicImage).mockResolvedValue(new Blob(['original-image-fixture'], { type: 'image/png' }));
  const chunks: Uint8Array[] = []; await exportReadingFile(source, { ...book, contentType: 'comic' }, chapters, { write: async data => { chunks.push(data); } }, new AbortController().signal, async () => {});
  const { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } = await import('@zip.js/zip.js'); const zip = new ZipReader(new Uint8ArrayReader(Buffer.concat(chunks)), { useWebWorkers: false });
  const entries = await zip.getEntries(); expect(entries.map(e => e.filename)).toEqual(['00001-第1章/00001.png', '00002-第2章/00001.png']);
  const file = entries[0]; if (!file.directory) expect(new TextDecoder().decode(await file.getData!(new Uint8ArrayWriter()))).toBe('original-image-fixture'); await zip.close();
});
it('rejects empty selections, aborts and unsupported image types, sanitizes archive paths', async () => {
  await expect(exportReadingFile(source, book, [], { write: async () => {} }, new AbortController().signal, async () => {})).rejects.toThrow('请选择');
  const ctrl = new AbortController(); ctrl.abort(); await expect(exportReadingFile(source, book, chapters, { write: async () => {} }, ctrl.signal, async () => {})).rejects.toThrow();
  expect(safeLibraryFilename('../a/b:*')).not.toMatch(/[/:*]/); expect(() => imageExtension('text/html')).toThrow();
});
