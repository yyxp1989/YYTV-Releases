import { BOOK_SOURCE_MAX_BYTES, bookSourcesFile, readBookSourceFile } from './books/sources';
import { sourceContentType } from './books/comics';
import type { BookSource } from './books/types';
import { SOURCE_IMPORT_MAX_BYTES } from './source-import';
import { SOURCE_JSON_FILENAMES } from './source-export';
import { liveSourcesFile } from './live-source-export';
import type { SourceListPayload } from './types';
import type { VodSourceTags } from './vod-source-tags';
import { parseSourceListPayload } from './source-list';
import { readVodCollections, vodCollectionsJson, type VodCollection } from './vod-collection-format';

export const SOURCE_ARCHIVE_PARTS = [
  { id: 'vod', label: '点播源', legacyName: 'vod-sources.json', maxBytes: SOURCE_IMPORT_MAX_BYTES },
  { id: 'text', label: '书源', legacyName: 'book-sources.json', maxBytes: BOOK_SOURCE_MAX_BYTES },
  { id: 'comic', label: '漫画源', legacyName: 'comic-sources.json', maxBytes: BOOK_SOURCE_MAX_BYTES },
  { id: 'live', label: '直播源', legacyName: 'live-sources.json', maxBytes: SOURCE_IMPORT_MAX_BYTES },
] as const;
type Part = (typeof SOURCE_ARCHIVE_PARTS)[number];
export type SourceArchiveKind = Part['id'];
export type SourceArchiveFile = Part & { file: File };
const MAX_ARCHIVE_BYTES = SOURCE_ARCHIVE_PARTS.reduce((size, part) => size + part.maxBytes, 64 * 1024);

export async function writeSourceArchive(sources: {
  vod: VodCollection[];
  books: BookSource[];
  live: SourceListPayload['liveSources'];
  tags?: VodSourceTags;
}, kinds: ReadonlySet<SourceArchiveKind>) {
  const files: { filename: string; blob: Blob }[] = [];
  for (const part of SOURCE_ARCHIVE_PARTS) {
    if (!kinds.has(part.id)) continue;
    const filename = SOURCE_JSON_FILENAMES[part.id];
    if (part.id === 'vod') {
      if (sources.vod.length) files.push({ filename, blob: vodCollectionsJson(sources.vod, part.maxBytes, sources.tags).file });
    } else if (part.id === 'live') {
      if (sources.live.length) files.push({ filename, blob: liveSourcesFile(sources.live) });
    } else {
      const rows = sources.books.filter(source => sourceContentType(source) === part.id);
      if (rows.length) files.push({ filename, blob: bookSourcesFile(rows) });
    }
  }
  if (!files.length) throw new Error('请选择有内容的源类型');
  const { ZipWriter, BlobWriter, BlobReader } = await import('@zip.js/zip.js');
  const zip = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false, zip64: false, level: 4 });
  for (const { filename, blob } of files) await zip.add(filename, new BlobReader(blob));
  return zip.close();
}

export async function readSourceArchive(file: Blob): Promise<SourceArchiveFile[]> {
  if (file.size > MAX_ARCHIVE_BYTES) throw new Error('数据源 ZIP 超过大小上限');
  const { ZipReader, BlobReader } = await import('@zip.js/zip.js');
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  const files = new Map<SourceArchiveKind, File>();
  try {
    for await (const entry of zip.getEntriesGenerator()) {
      const part = SOURCE_ARCHIVE_PARTS.find(item => SOURCE_JSON_FILENAMES[item.id] === entry.filename || item.legacyName === entry.filename);
      if (!part || entry.directory || entry.encrypted || files.has(part.id)) throw new Error('ZIP 中的文件名称或结构不符合 YYTV 数据源包格式');
      if (entry.uncompressedSize > part.maxBytes) throw new Error(`${part.label} JSON 超过大小上限`);
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let bytes = 0;
      const target = new WritableStream<Uint8Array>({
        write(chunk) {
          bytes += chunk.byteLength;
          if (bytes > part.maxBytes) throw new Error(`${part.label} JSON 超过大小上限`);
          chunks.push(new Uint8Array(chunk));
        },
      });
      await entry.getData(target, { checkSignature: true, checkOverlappingEntry: true });
      files.set(part.id, new File(chunks, SOURCE_JSON_FILENAMES[part.id], { type: 'application/json' }));
    }
    if (!files.size) throw new Error('ZIP 中没有可导入的数据源文件');
    return SOURCE_ARCHIVE_PARTS.flatMap(part => {
      const file = files.get(part.id);
      return file ? [{ ...part, file }] : [];
    });
  } finally {
    await zip.close();
  }
}

/** Check local rules before a destructive import; network checks still run in each import step. */
export async function checkCleanImportFiles(files: SourceArchiveFile[]) {
  for (const part of files) {
    try {
      if (part.id === 'vod') {
        if (!readVodCollections(JSON.parse(await part.file.text()))?.sources.length) throw new Error('没有可导入的点播源');
      } else if (part.id === 'live') {
        const list = parseSourceListPayload(JSON.parse(await part.file.text()));
        if (list.sources.length || !list.liveSources.length || list.stats?.truncated) throw new Error('直播源清单无效或超出导入上限');
      } else {
        const { sources, skipped } = await readBookSourceFile(part.file);
        if (skipped || sources.some(source => sourceContentType(source) !== part.id)) throw new Error('源类型或规则不匹配');
      }
    } catch (error) {
      const reason = error instanceof SyntaxError ? 'JSON 格式不正确' : error instanceof Error ? error.message : '源文件无法读取';
      throw new Error(`${part.label}文件无法导入 · ${reason}`);
    }
  }
}
