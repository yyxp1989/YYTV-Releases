import { expect, it } from 'vitest';
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';
import { checkCleanImportFiles, readSourceArchive, writeSourceArchive } from './source-archive';
import { parseSourceListText } from './source-list-input';
import { parseBookSources } from './books/sources';
import { enabledLiveSourceRows } from './live-source-export';
import { planLiveSourceImport } from './source-import';
import { SOURCE_JSON_FILENAMES } from './source-export';

const collection = { id: 'movies', name: '电影合集', kind: 'collection' as const, rows: Array.from({ length: 101 }, (_, i) => ({
  key: String(i), name: `电影源 ${i}`, url: `https://movies.example/api/${i}`, vodGroup: '综合', enabled: i !== 0,
})) };
const books = ([0, 2] as const).map(bookSourceType => ({
  id: String(bookSourceType), bookSourceType, bookSourceName: '测试源', bookSourceUrl: 'https://read.example/',
  ruleSearch: { bookList: '.item' }, enabled: bookSourceType !== 0,
}));
const live = Array.from({ length: 51 }, (_, i) => ({
  name: `直播源 ${i}`, url: `https://1.1.1.1/list/${i}.m3u`, epg: 'https://1.1.1.1/guide.xml',
}));
const sources = { vod: [collection], books, live };

it('round-trips four documents through the regular readers with stable names and ordering', async () => {
  const address = collection.rows[0].url;
  const zip = await writeSourceArchive({ ...sources, tags: {
    names: ['自定义'], assignments: { [address]: 'custom:自定义' }, disabledCategories: { [address]: ['movie'] },
    hCategoryOverrides: { [address]: { '22': 'anime' } },
  } }, new Set(['live', 'comic', 'text', 'vod']));
  const entries = await readSourceArchive(zip);
  expect(entries.map(({ id, file }) => [id, file.name])).toEqual(Object.entries(SOURCE_JSON_FILENAMES));
  const [vod, text, comic, stream] = entries;
  const result = await parseSourceListText(await vod.file.text());
  expect(result.sources).toHaveLength(101);
  expect(result.vodCollections?.[0].name).toBe('电影合集');
  expect(result.sources[0]).toMatchObject({ enabled: false, vodGroup: '综合' });
  expect(result.vodTags?.[address]).toMatchObject({ names: ['自定义'], assignments: ['custom:自定义'], disabled: ['movie'], hCategories: { '22': 'anime' } });
  expect(parseBookSources(await text.file.text()).sources[0]).toMatchObject({ bookSourceType: 0, enabled: false });
  expect(parseBookSources(await comic.file.text()).sources[0]).toMatchObject({ bookSourceType: 2, enabled: true });
  expect((await parseSourceListText(await stream.file.text())).liveSources).toEqual(live);
});

it('omits unchecked types and accepts the earlier archive names', async () => {
  const archive = await writeSourceArchive(sources, new Set(['comic']));
  expect((await readSourceArchive(archive)).map(file => file.id)).toEqual(['comic']);
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await zip.add('book-sources.json', new BlobReader(new Blob(['[]'])));
  expect((await readSourceArchive(await zip.close()))[0].file.name).toBe(SOURCE_JSON_FILENAMES.text);
});

it('rejects unrelated files, duplicate types and oversized module contents', async () => {
  const unrelated = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await unrelated.add('unexpected.json', new BlobReader(new Blob(['[]'])));
  await expect(readSourceArchive(await unrelated.close())).rejects.toThrow('结构不符合');

  const duplicate = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await duplicate.add('book-sources.json', new BlobReader(new Blob(['[]'])));
  await duplicate.add(SOURCE_JSON_FILENAMES.text, new BlobReader(new Blob(['[]'])));
  await expect(readSourceArchive(await duplicate.close())).rejects.toThrow('结构不符合');

  const oversized = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await oversized.add(SOURCE_JSON_FILENAMES.vod, new BlobReader(new Blob(['a'.repeat(2 * 1024 * 1024 + 1)])));
  await expect(readSourceArchive(await oversized.close())).rejects.toThrow('大小上限');
});


it('counts only selected live sources and skips an existing normalized URL when restoring', () => {
  const existing = { ...live[0], fromSubscriptions: [] };
  const variant = { ...existing, url: existing.url.replace('https://1.1.1.1', 'https://1.1.1.1:443') + '#label' };
  const state = { liveEnvSources: [], liveSubscriptions: [existing, variant, { ...live[1], fromSubscriptions: [] }], liveSelectedUrls: [existing.url, variant.url] };
  const rows = enabledLiveSourceRows(state);
  expect(rows).toEqual([live[0]]);
  const imported = planLiveSourceImport({ ...state, liveSubscriptions: [variant], liveSelectedUrls: [] }, rows);
  expect(imported.liveCount).toBe(0);
  expect(imported.duplicates).toBe(1);
  expect(imported.patch.liveSelectedUrls).toEqual([]);
});


it('validates the module contents before offering to clear an existing library', async () => {
  await expect(checkCleanImportFiles(await readSourceArchive(
    await writeSourceArchive(sources, new Set(['vod', 'text', 'comic', 'live'])),
  ))).resolves.toBeUndefined();
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await zip.add(SOURCE_JSON_FILENAMES.text, new BlobReader(new Blob([JSON.stringify(books.filter(source => source.bookSourceType === 2))])));
  await expect(checkCleanImportFiles(await readSourceArchive(await zip.close()))).rejects.toThrow('书源文件无法导入');
});
