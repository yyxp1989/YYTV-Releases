import { expect, it } from 'vitest';
import { uniqueAdultPlaybacks } from './adult-catalog';
import { cmsCatalogFingerprint, parseSearchList } from './cms-parser';
import { findSourceMirrors, installedSourcesToRecheck } from './source-mirrors';
import { sourceCheckFingerprint } from './source-policy';
import type { SourceCheckRecord, SourceConfig } from './types';

const original = { key: 'original', name: '主源', url: 'https://original.example/api' };
const mirror = { key: 'mirror', name: '镜像入口', url: 'https://mirror.example/api' };
const alternative = { key: 'alternative', name: '其他源', url: 'https://other.example/api' };
const category = [{ name: '里番动漫', typeId: '6', kind: 'adult' as const }];
const rows = ['甲', '乙', '丙'].map((title, index) => ({
  vod_id: index + 1, vod_name: title, type_name: '里番动漫', vod_year: '2026',
  vod_play_url: `第1集$https://cdn.example/${index}.m3u8`,
}));

function result(source: SourceConfig, props: Partial<SourceCheckRecord> = {}): SourceCheckRecord {
  return { status: 'playable', ms: 10, checkedAt: 1, fingerprint: sourceCheckFingerprint(source),
    catalogFingerprint: cmsCatalogFingerprint(rows, 72, category), catalogSamples: rows.map(row => ({ title: row.vod_name })), ...props };
}

it('requires matching catalogs and complete sample playback lines across different API addresses', () => {
  const signature = cmsCatalogFingerprint(rows, '72', category);
  expect(signature).toMatch(/^[0-9a-f]{64}$/);
  expect(cmsCatalogFingerprint([...rows].reverse(), 72, category)).toBe(signature);
  expect(cmsCatalogFingerprint(rows, 73, category)).not.toBe(signature);
  expect(cmsCatalogFingerprint(rows, 72, [...category, { name: '影片' }])).not.toBe(signature);
  expect(cmsCatalogFingerprint(rows.slice(0, 2), 72, category)).toBeUndefined();
  const extra = [{ ...rows[0], vod_play_url: rows[0].vod_play_url + '$$$备用$https://other.example/show.m3u8' }, ...rows.slice(1)];
  expect(cmsCatalogFingerprint(extra, 72, category)).not.toBe(signature);
  expect(cmsCatalogFingerprint(rows.map(row => ({ ...row, vod_play_url: rows[0].vod_play_url })), 72, category)).toBeUndefined();
});

it('defaults to one playable mirror and checks matching legacy installed sources without overwriting selections', () => {
  const reports = { original: result(original), mirror: result(mirror), alternative: result(alternative, { catalogFingerprint: 'other' }) };
  expect([...findSourceMirrors([original, mirror, alternative], reports)]).toEqual([['mirror', '主源']]);
  expect([...findSourceMirrors([mirror, alternative], reports, [original], reports)]).toEqual([['mirror', '主源']]);
  expect(findSourceMirrors([{ ...original, enabled: false }, mirror], reports).size).toBe(0);
  expect(findSourceMirrors([original, { ...mirror, isAdult: true }], reports).size).toBe(0);
  expect(installedSourcesToRecheck([reports.mirror], [original, alternative], {
    original: result(original, { catalogFingerprint: undefined }),
  })).toEqual([original]);
});

it('counts identical media once on H cards while keeping distinct playback variants', () => {
  const same = (source: SourceConfig) => parseSearchList({ list: rows }, source)[0];
  const different = parseSearchList({ list: [{ ...rows[0], vod_play_url: `${rows[0].vod_play_url}?variant=other` }] }, alternative)[0];
  expect(uniqueAdultPlaybacks([same(original), same(mirror), different]).map(item => item.sourceKey)).toEqual(['original', 'alternative']);
});
