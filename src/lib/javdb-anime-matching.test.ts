import { expect, it } from 'vitest';
import { prepareAnimeIndexMatcher } from './javdb-anime-matching';
import type { CoverSignature } from './adult-cover-match';
import type { SearchResultItem } from './types';

const poster: CoverSignature = { bits: 0xb93154a3c591275an, color: [130, 120, 132], aspect: 0.7 };
const source = (name: string, vodId: string, catalogNumber?: string): SearchResultItem =>
  ({ name, vodId, sourceKey: 's1', sourceName: '样例源', cmsMetadata: { catalogNumber } });

it('相似封面找出不同译名的候选，同时排除不同番号和明确不同集数', () => {
  const translated = source('中文合集', 'translated');
  const exact = source('片源译名 第2集', 'exact', 'AN-242');
  const rows = [translated, exact, source('同系列 第1集', 'episode'), source('相同海报', 'other', 'AN-822')];
  const find = prepareAnimeIndexMatcher(rows.map(item => ({ item, signatures: [poster] })));
  const entry = { id: '242', title: '別のタイトル #2', number: 'AN-242' };
  expect(find(entry)).toMatchObject({ confirmed: [{ item: exact }], candidates: [{ item: exact }] });
  expect(find(entry, poster)).toEqual({
    confirmed: [{ item: exact, similar: true, distance: 0 }],
    candidates: [{ item: exact, similar: true, distance: 0 }, { item: translated, similar: true, distance: 0 }],
  });
});
