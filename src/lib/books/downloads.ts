import { libraryDB } from './storage';
import { sourceFingerprint } from './source-health';
import { isComicBook } from './comics';
import { registerUpdateSaver } from '@/lib/app-update';
import { exportReadingFile, safeLibraryFilename, type LibraryExportTarget } from './download-export';
import type { BookChapter, LibraryBook } from './types';
import type { LibraryDownload } from './local-media-types';
const jobs = new Map<string, { controller: AbortController; finished: Promise<void> }>();
const CHUNK_BYTES = 4 * 1024 * 1024;
let initialized: Promise<void> | undefined;
export function initializeLibraryDownloads() {
  if (!initialized) initialized = (async () => {
    await libraryDB.downloads.where('status').anyOf('running', 'queued').modify({ status: 'interrupted', error: '上次任务已中断，可重新下载；已完成的文件保留', updatedAt: Date.now() });
    registerUpdateSaver(async () => { for (const job of jobs.values()) job.controller.abort(); await Promise.all([...jobs.values()].map(j => j.finished)); });
  })().catch(e => { initialized = undefined; throw e; });
  return initialized;
}
export async function startLibraryDownload(book: LibraryBook, chapters: BookChapter[], retryId?: string): Promise<boolean> {
  await initializeLibraryDownloads(); const desktop = window.libreTVDesktop; if (!desktop) throw Error('下载到本地仅在 Mac App 可用');
  if (jobs.size) throw Error('请等待当前图书馆下载完成或取消后再开始');
  if (!chapters.length || chapters.length > 50000) throw Error('请选择有效的章节范围');
  const source = await libraryDB.sources.get(book.sourceId); if (!source) throw Error('阅读源已移除，请先重新添加');
  const fingerprint = sourceFingerprint(source), filename = `${safeLibraryFilename(book.name)}.${isComicBook(book) ? 'cbz' : 'txt'}`;
  if (jobs.size) throw Error('请等待当前图书馆下载完成或取消后再开始');
  const id = retryId || crypto.randomUUID();
  // Reserve the slot before the native file picker awaits a user decision.
  const controller = new AbortController(); let settle!: () => void;
  const finished = new Promise<void>(resolve => { settle = resolve; }); jobs.set(id, { controller, finished });
  let receipt: string | null = null;
  try {
    receipt = await desktop.librarySaveOpen(filename); if (!receipt) { jobs.delete(id); settle(); return false; }
    const row: LibraryDownload = { id, book, chapters, fingerprint, filename, status: 'queued', done: 0, pages: 0, bytes: 0, current: '', createdAt: Date.now(), updatedAt: Date.now() };
    await libraryDB.downloads.put(row);
    const fileId = receipt;
    void (async () => {
      let bytes = 0;
      const { signal } = controller;
      const comicPage = desktop.librarySaveComicPage;
      const target: LibraryExportTarget = {
        async write(data) {
          for (let offset = 0; offset < data.byteLength; offset += CHUNK_BYTES) {
            signal.throwIfAborted();
            const chunk = data.subarray(offset, offset + CHUNK_BYTES);
            await desktop.librarySaveWrite(fileId, chunk);
            bytes += chunk.byteLength;
          }
        },
        writeComicPage: comicPage && (async (name, image) => {
          const first = new Uint8Array(await image.slice(0, CHUNK_BYTES).arrayBuffer());
          signal.throwIfAborted();
          await comicPage(fileId, name, image.size, first);
          bytes += first.byteLength;
          for (let offset = first.byteLength; offset < image.size; offset += CHUNK_BYTES) {
            signal.throwIfAborted();
            await target.write(new Uint8Array(await image.slice(offset, offset + CHUNK_BYTES).arrayBuffer()));
          }
        }),
      };
      try {
        signal.throwIfAborted(); await libraryDB.downloads.update(id, { status: 'running' });
        await exportReadingFile(source, book, chapters, target, signal, async (done, pages, current) => {
          signal.throwIfAborted(); const latest = await libraryDB.sources.get(source.id);
          if (!latest || sourceFingerprint(latest) !== fingerprint) throw Error('阅读源规则已变化，请重新下载');
          await libraryDB.downloads.update(id, { done, pages, bytes, current, updatedAt: Date.now() });
        });
        signal.throwIfAborted(); const size = await desktop.librarySaveClose(fileId);
        await libraryDB.downloads.update(id, { status: 'completed', receipt: fileId, bytes: size ?? bytes, current: '', updatedAt: Date.now() });
      } catch (e) {
        await desktop.librarySaveAbort(fileId).catch(() => {});
        await libraryDB.downloads.update(id, { status: controller.signal.aborted ? 'cancelled' : 'failed', error: controller.signal.aborted ? undefined : e instanceof Error ? e.message : '下载失败', updatedAt: Date.now() }).catch(() => {});
      } finally { jobs.delete(id); settle(); }
    })();
    return true;
  } catch (e) { if (receipt) await desktop.librarySaveAbort(receipt).catch(() => {}); jobs.delete(id); settle(); throw e; }
}
export async function cancelLibraryDownload(id: string) { const job = jobs.get(id); if (job) { job.controller.abort(); await job.finished; } }
export async function removeLibraryDownload(row: LibraryDownload) {
  if (jobs.has(row.id)) throw Error('请先取消下载');
  if (row.receipt) await window.libreTVDesktop?.librarySaveForget(row.receipt);
  await libraryDB.downloads.delete(row.id);
}
