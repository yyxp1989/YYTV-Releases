import { describe, expect, it } from 'vitest';
import { actorInCast, isSupplement } from './actor-identity';
import { actorPageItems, actorPlaybackCandidates, actorReleaseDate, creditedWork, mergeActorWork, personSuggestion, sameActorWork, sourceActorWork, verifyPerson, type ActorWork } from './actor-search-model';
import { filterRelevantResults, parseSearchList } from './cms-parser';

const actor = { id: '123', name: '朱一龙', latin: 'Yilong Zhu' };
const source = { key: 'source', name: '测试源', url: 'https://example.com/api' };
const credit = (fields: Record<string, unknown> = {}, roles = ['演员']) => creditedWork({ roles, work: { id: '100', title: '人生大事', type: 'movie', year: '2022', card_subtitle: '2022 / 中国大陆 / 剧情 家庭', ...fields } });
const film = credit()!;
describe('actor identity and credited works', () => {
  it.each(['朱一龙,白宇', '主演：朱一龙（饰 小莫） / 王某', '朱一龙 Yilong Zhu', '朱一龙|朱某'])('accepts a complete cast name: %s', cast => expect(actorInCast('朱一龙', cast)).toBe(true));
  it.each(['朱一龙粉丝', '朱一', '朱一龙腾', '朱一,龙', ''])('rejects partial names: %s', cast => expect(actorInCast('朱一龙', cast)).toBe(false));
  it('does not confuse a film suggestion with a person or choose between ambiguous names', () => {
    expect(personSuggestion([{ id: '1', type: 'movie', title: '朱一龙' }], '朱一龙')).toBeNull();
    expect(personSuggestion([{ id: '1', type: 'celebrity', title: '朱一龙' }, { id: '2', type: 'celebrity', title: '朱一龙' }], '朱一龙')).toBeNull();
    expect(personSuggestion([{ id: '123', type: 'celebrity', title: '朱一龙', sub_title: 'Yilong Zhu' }], 'yilong zhu')).toEqual(actor);
    expect(() => verifyPerson({ title: '朱亚文' }, '朱一龙', actor)).toThrow();
    expect(verifyPerson({ id: '999', title: '朱一龙' }, '朱一龙', actor).id).toBe('123');
  });
  it.each(['导演', '编剧', '制片人'])('excludes works without acting credits: %s', role => expect(credit({}, [role])).toBeUndefined());
  it('keeps guest/self works and variety under TV, excludes animation and supplements', () => {
    expect(credit({ type: 'tv', card_subtitle: '2023 / 中国大陆 / 真人秀' }, ['自己'])).toMatchObject({ kind: 'tv' });
    expect(credit({ card_subtitle: '2023 / 日本 / 动画' })).toBeUndefined();
    expect(credit({ title: '人生大事【预告片】' })).toBeUndefined();
    expect(isSupplement('预告犯')).toBe(false);
    expect(isSupplement('消失的她', '', '预告片')).toBe(true);
  });
  it('preserves actual cast matches through the production CMS parser and title relevance filter', () => {
    const items = parseSearchList({ list: [
      { vod_id: 1, vod_name: '人生大事', vod_actor: '朱一龙,杨恩又', type_name: '剧情片', vod_year: '2022' },
      { vod_id: 2, vod_name: '无关影片', vod_actor: '朱一龙腾', type_name: '剧情片' },
      { vod_id: 3, vod_name: '人生大事【电影解说】', vod_actor: '朱一龙', type_name: '剧情片' },
    ] }, source);
    expect(filterRelevantResults(items, '朱一龙').map(item => item.name)).toEqual(['人生大事']);
    expect(filterRelevantResults(items, '人生大事')[0].vodId).toBe('1');
    expect(sourceActorWork(items[0], actor)).toMatchObject({ title: '人生大事', kind: 'movie' });
  });
  it('merges verified multi-date releases and language/year suffixes, retains key and candidates', () => {
    const indexed = credit({ title: '消失的她', year: '2022', pubdate: ['2022-12-25(海南岛电影节)', '2023-06-22(中国大陆)'] })!;
    const sourceItem = { sourceKey: 'a', sourceName: 'A', vodId: '1', name: '消失的她2023（国语）', year: '2023', typeName: '剧情片', actor: '朱一龙' };
    const found = sourceActorWork(sourceItem, actor)!;
    expect(sameActorWork(indexed, found)).toBe(true);
    const merged = mergeActorWork(found, indexed);
    expect(merged.key).toBe(found.key);
    expect(merged.doubanId).toBe('100');
    expect(merged.candidates).toEqual([sourceItem]);
    expect(actorPlaybackCandidates([sourceItem, { ...sourceItem, name: '消失的她第二季' }, { ...sourceItem, year: '2019' }, { ...sourceItem, typeName: '动漫' }], indexed)).toEqual([sourceItem]);
  });
  it('checks title for unknown source categories and keeps remakes/seasons separate', () => {
    const candidate = { sourceKey: 'a', sourceName: 'A', vodId: '1', name: '其他片子', year: '2022' };
    expect(actorPlaybackCandidates([candidate], film)).toEqual([]);
    expect(sameActorWork(film, { ...film, year: '2010', releaseYears: ['2010'] })).toBe(false);
    expect(sameActorWork({ ...film, title: '重启第一季' }, { ...film, title: '重启第二季' })).toBe(false);
  });
  it('does not merge films and TV or duplicate updated cards across pages', () => {
    expect(sameActorWork(film, { ...film, kind: 'tv' })).toBe(false);
    const changed: ActorWork = { ...film, cover: 'https://example.com/new.jpg' };
    expect(actorPageItems([{ person: actor, items: [film], warnings: [] }, { person: actor, items: [changed], warnings: [] }])).toEqual([changed]);
  });
  it('orders the merged cross-page list newest first, including later source results and date updates', () => {
    const old: ActorWork = { ...film, key: 'old', year: '2012', date: '2012-02-27' };
    const recent: ActorWork = { ...film, key: 'recent', year: '2026', date: undefined };
    const first: ActorWork = { ...film, key: 'early', year: '2024', date: '2024-01-05' };
    const later: ActorWork = { ...film, key: 'later', year: '2024', date: '2024-10-11' };
    const unknown: ActorWork = { ...film, key: 'unknown', year: undefined, date: undefined };
    const pages = [{ person: actor, items: [old, first, unknown], warnings: [] }, { person: actor, items: [recent, later], warnings: [] }];
    expect(actorPageItems(pages).map(work => work.key)).toEqual(['recent', 'later', 'early', 'old', 'unknown']);
    const updated = actorPageItems([...pages, { person: actor, items: [{ ...first, date: '2024-12-01' }], warnings: [] }]);
    expect(updated.map(work => work.key)).toEqual(['recent', 'early', 'later', 'old', 'unknown']);
    expect(updated.filter(work => work.kind === 'movie').map(work => work.key)).toEqual(updated.map(work => work.key));
  });
  it('compares movie and TV release dates together and retains order within each filter', () => {
    const works: ActorWork[] = [
      { ...film, key: 'tv-old', kind: 'tv', year: '2023', date: '2023-12-01' },
      { ...film, key: 'movie-old', year: '2024', date: '2024-03-01' },
      { ...film, key: 'tv-new', kind: 'tv', year: '2025', date: undefined },
      { ...film, key: 'movie-new', year: '2024', date: '2024-10-01' },
    ];
    const sorted = actorPageItems([{ person: actor, items: works, warnings: [] }]);
    expect(sorted.map(work => work.key)).toEqual(['tv-new', 'movie-new', 'movie-old', 'tv-old']);
    expect(sorted.filter(work => work.kind === 'tv').map(work => work.key)).toEqual(['tv-new', 'tv-old']);
    expect(sorted.filter(work => work.kind === 'movie').map(work => work.key)).toEqual(['movie-new', 'movie-old']);
  });
  it('extracts valid release dates, retains partial precision and rejects invalid calendar dates', () => {
    expect(actorReleaseDate('2024-02-29(中国大陆)')).toBe('2024-02-29');
    expect(actorReleaseDate('2026-3')).toBe('2026-03');
    expect(actorReleaseDate('2026(待定)')).toBe('2026');
    for (const invalid of ['2023-02-29', '2024-13-01', '2024-01-32', '2024-00-12', '未知']) expect(actorReleaseDate(invalid)).toBeUndefined();
    expect(credit({ year: '2024', pubdate: ['2024-03-01(电影节)', '2024-08-16(中国大陆)'] })?.date).toBe('2024-03-01');
    expect(credit({ title: '消失的她', year: '2022', pubdate: ['2023-06-22(中国大陆)', '2022-12-25(电影节)'] })?.date).toBe('2022-12-25');
    expect(credit({ year: '2024', release_date: '2024-04-12' })?.date).toBe('2024-04-12');
  });
  it('puts missing dates last, falls back to years and keeps ties stable without guessing', () => {
    const works = [
      { ...film, key: 'unknown', year: undefined, date: 'not a date' },
      { ...film, key: 'year-a', year: '2024', date: undefined },
      { ...film, key: 'day', year: '2024', date: '2024-03-02' },
      { ...film, key: 'year-b', year: '2024', date: undefined },
      { ...film, key: 'month', year: '2024', date: '2024-03' },
    ];
    expect(actorPageItems([{ person: actor, items: works, warnings: [] }]).map(work => work.key)).toEqual(['day', 'month', 'year-a', 'year-b', 'unknown']);
    expect(mergeActorWork(film, { ...film, date: '2022-06-24' }).date).toBe('2022-06-24');
  });
});
