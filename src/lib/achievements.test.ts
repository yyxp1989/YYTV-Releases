import { describe, expect, it } from 'vitest';
import { achievementProgress, achievements, mergeFinishedWorks, type FinishedWork } from './achievements';

const short = (id: string, tags: string[] = []): FinishedWork => ({ kind:'short', title:'测试短剧'+id, seriesId:id, tags });
const movie = (title: string, extra: Partial<FinishedWork> = {}): FinishedWork => ({ kind:'movie', title, year:2006, ...extra });
const byId = (items: FinishedWork[]) => new Map(achievementProgress(items, undefined,2030).map(row => [row.badge.id,row.count]));

describe('cinema achievements', () => {
  it('groups badges by media kind independently of catalog order', () => {
    const sizes = ['movie', 'tv', 'anime', 'short', undefined].map(kind =>
      achievements.filter(badge => badge.kind === kind).length);
    expect(sizes).toEqual([15, 15, 15, 24, 4]);
    expect(new Set(achievements.map(row => row.id)).size).toBe(73);
  });
  it('isolates categories and requires two works for mixed genres', () => {
    const mix = movie('甲', { tags: ['科幻电影','历史'] });
    const anime = movie('乙', {kind:'anime',tags:['科幻动漫']});
    expect(byId([mix,anime]).get('movie-time')).toBe(1);
    expect(byId([mix,anime]).get('anime-mecha')).toBe(1);
    expect(byId([mix,anime]).get('tv-credits')).toBe(0);
    expect(byId([mix,movie('丙',{tags:['科幻']})]).get('movie-time')).toBe(2);
    expect(byId([movie('丁',{kind:'tv',tags:['悬疑剧']})]).get('tv-mystery')).toBe(1);
  });
  it('counts a stable series ID once and requires both compound tags', () => {
    const items = [short('1',['漫剧','公路','求生']), short('1',['漫剧','公路']), short('2',['公路']),
      short('3',['公路求生','AI短剧']), short('4',['ＡＩ 剧'])];
    expect(mergeFinishedWorks(items)).toHaveLength(4);
    expect(byId(items).get('short-road')).toBe(2);
    expect(byId(items).get('short-comic-survival')).toBe(1);
    expect(byId(items).get('first-ai')).toBe(1);
  });
  it('uses the short ID even if only one record has a season', () => {
    const work = short('441');
    const friend = { ...work, season: 4, title: '测试短剧第四季' };
    expect(mergeFinishedWorks([work, friend])).toHaveLength(1);
    expect(achievementProgress([work], { recommended: [friend], shared: false })
      .find(row => row.badge.id === 'recommend-hit')?.count).toBe(1);
  });
  it('requires different works for genre exploration and recognizable formats for the short trio', () => {
    const items = [movie('1',{tags:['科幻','喜剧','爱情']}), movie('2',{tags:['喜剧']}), movie('3',{tags:['爱情']})];
    expect(byId(items.slice(0,1)).get('new-taste')).toBe(1);
    expect(byId(items).get('new-taste')).toBe(3);
    const format = [short('1',['漫剧']),short('2',['漫剧']),short('3',['真人剧']),short('4',['真人短剧']),short('5',['AI剧'])];
    expect(byId([...format,short('6',['AI剧','漫剧'])]).get('short-switch')).toBe(5);
    expect(byId([...format,short('6',['AI剧'])]).get('short-switch')).toBe(6);
  });
  it('deduplicates release identities while keeping seasons and remakes separate', () => {
    const items = [movie('1'), movie('1',{doubanId:'41'}), movie('1',{year:2026}), movie('1',{season:2}), movie('1',{year:undefined})];
    expect(mergeFinishedWorks(items)).toHaveLength(3);
    expect(byId([movie('小众',{imdbRating:8})]).get('hidden-gem')).toBe(0);
    expect(byId([movie('小众',{imdbRating:8,imdbVotes:500})]).get('hidden-gem')).toBe(1);
  });
  it('unlocks social badges from legitimate recommendation and shared-finish evidence', () => {
    const rows = achievementProgress([movie('真·片名')],{recommended:[movie('真片名')],shared:true});
    expect(rows.find(row=>row.badge.id==='recommend-hit')?.count).toBe(1);
    expect(rows.find(row=>row.badge.id==='shared-finish')?.count).toBe(1);
  });
});
