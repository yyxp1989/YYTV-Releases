import { beforeEach, expect, it, vi } from 'vitest';
import { AdultCoverScan } from './adult-cover-scan';
import { readAdultCoverSignature, type CoverSignature } from './adult-cover-match';
import type { SearchResponse, SearchResultItem, SourceConfig } from './types';

vi.mock('./adult-cover-match', async original => ({
  ...await original<typeof import('./adult-cover-match')>(),
  readAdultCoverSignature: vi.fn(),
}));

const sources: SourceConfig[] = ['A', 'B', 'C'].map(key => ({ key, name: key, url: 'https://' + key + '.test/' }));
const item = (source: SourceConfig, id: string): SearchResultItem => ({
  vodId: id, name: '源内译名 ' + id, sourceKey: source.key, sourceName: source.name, pic: 'https://images.example/' + id,
});
const reference: CoverSignature = { bits: 0b1010010101010101n, color: [120, 125, 130], aspect: 0.75 };
const noise: CoverSignature = { ...reference, bits: 0b0101101010101010n };
const page = (list: SearchResultItem[], hasMore = false): SearchResponse => ({ list, failures: [], hasMore });

beforeEach(() => {
  vi.mocked(readAdultCoverSignature).mockImplementation(async (_section, url) =>
    url === 'reference' || url?.endsWith('/match') ? reference : noise);
});

it('首个源有大量缓存时，另外两源也会查询，第二页译名不同仍可通过封面命中', async () => {
  const load = vi.fn(async (source: SourceConfig, number: number) => {
    if (source.key === 'C') return number === 1 ? page([item(source, 'c1')], true) : page([item(source, 'match')]);
    return page([item(source, 'b1')]);
  });
  const scan = new AdultCoverScan('anime', 'reference', sources, load, rows => rows);
  scan.add(Array.from({ length: 60 }, (_, index) => item(sources[0], 'a' + index)));
  const publish = vi.fn();
  await scan.scan(new AbortController().signal, publish);
  expect(load.mock.calls.map(([source, number]) => [source.key, number])).toEqual([['B', 1], ['C', 1], ['C', 2]]);
  expect(scan.progress().candidates).toEqual([{ item: item(sources[2], 'match'), similar: true, distance: 0 }]);
  expect(publish).toHaveBeenCalled();
});

it('暂停保留已命中结果，继续检查未完成的候选并重新尝试失败页', async () => {
  const controller = new AbortController();
  const load = vi.fn(async (source: SourceConfig, number: number) => {
    if (source.key === 'B' && load.mock.calls.filter(([row]) => row.key === 'B').length === 1) throw Error('离线');
    return page([item(source, source.key + number)]);
  });
  const scan = new AdultCoverScan('anime', 'reference', sources, load, rows => rows);
  scan.add([item(sources[0], 'match')]);
  await scan.scan(controller.signal, () => {});
  expect(scan.progress().candidates).toHaveLength(1);
  expect(load).not.toHaveBeenCalled();
  await expect(scan.scan(controller.signal, progress => {
    if (progress.sources.some(source => source.issue === 'failed')) controller.abort();
  })).rejects.toMatchObject({ name: 'AbortError' });
  expect(scan.progress().candidates).toHaveLength(1);
  await scan.scan(new AbortController().signal, () => {});
  expect(load.mock.calls.filter(([source]) => source.key === 'B').map(([, number]) => number)).toEqual([1, 1]);
  expect(scan.progress()).toMatchObject({ more: false, candidates: [{ item: item(sources[0], 'match') }] });
});

it('检测到源反复返回同一目录页时结束该源并说明原因', async () => {
  const load = vi.fn(async (source: SourceConfig) => page([item(source, 'same-catalog-page')], true));
  const scan = new AdultCoverScan('anime', 'reference', [sources[0]], load, rows => rows);
  await scan.scan(new AbortController().signal, () => {});
  expect(load).toHaveBeenCalledTimes(2);
  expect(scan.progress()).toMatchObject({ checked: 1, more: false, sources: [{ pages: 2, issue: 'repeated' }] });
});
