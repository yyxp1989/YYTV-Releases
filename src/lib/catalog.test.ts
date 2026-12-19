import { describe, expect, it } from 'vitest';
import { aggregateResults, matchingCandidates } from './catalog';
import type { SearchResultItem } from './types';
const item = (name: string, year?: string, id = name + year): SearchResultItem => ({ name, year, sourceKey: id, sourceName: id, vodId: id });
describe('catalog identity', () => {
  it('杯雪 punctuation variants form one film with all source records', () => {
    const records = Array.from({ length: 13 }, (_, i) => item(i % 2 ? '杯雪一战成名' : '杯雪·一战成名', '2026', String(i)));
    expect(aggregateResults(records)).toMatchObject([{ name: '杯雪·一战成名', year: '2026', items: records }]);
  });
  it('normalizes year placeholders without merging different years, sequels or commentary', () => {
    expect(aggregateResults([item('电影', '2026'), item('电影', '2026年'), item('电影', '0')])).toHaveLength(1);
    expect(aggregateResults([item('电影', '2026'), item('电影', '1999')])).toHaveLength(2);
    expect(aggregateResults([item('庆余年第一季'), item('庆余年第二季'), item('庆余年第一季[电影解说]')])).toHaveLength(3);
  });
  it('requires exact normalized identity for recommendation and failover', () => {
    const records = [item('杯雪一战成名', '2026'), item('杯雪', '2026'), item('杯雪·一战成名[电影解说]', '2026'), item('杯雪·一战成名', '1999')];
    expect(matchingCandidates(records, '杯雪·一战成名', '2026')).toEqual([records[0]]);
  });
  it('separates ambiguous same-source titles without removing ordinary cross-source aggregation', () => {
    const records = [item('片目', '2026', '1'), item('片目', '2026', '2'), { ...item('片目', '2026', '3'), sourceKey: '1' }];
    expect(aggregateResults(records.slice(0, 2), { separateSameSourceTitles: true })).toHaveLength(1);
    const groups = aggregateResults(records, { separateSameSourceTitles: true });
    expect(groups.map(group => group.items.map(entry => entry.vodId))).toEqual([['1'], ['2'], ['3']]);
    expect(new Set(groups.map(group => group.key)).size).toBe(3);
  });
});
