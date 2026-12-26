import { describe, expect, it } from 'vitest';
import { achievementProgress, achievements, canSyncAchievement, mergeFinishedWorks, type FinishedWork } from './achievements';

const short = (id: string, tags: string[] = []): FinishedWork => ({ kind:'short', title:'测试短剧'+id, seriesId:id, tags });
const movie = (title: string, extra: Partial<FinishedWork> = {}): FinishedWork => ({ kind:'movie', title, year:2006, ...extra });
const byId = (items: FinishedWork[]) => new Map(achievementProgress(items, undefined,2030).map(row => [row.badge.id,row.count]));

describe('cinema achievements', () => {
  it('groups badges by media kind independently of catalog order', () => {
    const sizes = ['movie', 'tv', 'anime', 'short', undefined].map(kind =>
      achievements.filter(badge => badge.kind === kind).length);
    expect(sizes).toEqual([15, 15, 15, 42, 4]);
    expect(new Set(achievements.map(row => row.id)).size).toBe(91);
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
  it('recognizes Hongguo themes without partial matches or inventing challenge evidence', () => {
    const rows = [
      short('1', ['漫剧', '高能生存', '奇幻脑洞', '公路', '命运翻盘']),
      short('2', ['AI漫剧', '末世求生', '玄幻仙侠', '时空穿梭']),
      short('3', ['真人剧', '轻松搞笑', '修仙问道']),
      short('4', ['AI剧', '公路', '极限生存', '奇幻脑洞']),
      short('5', ['星际穿越', '冒险', '公路', '天灾']),
    ];
    const counts = byId([...rows, ...rows]);
    expect(counts.get('short-comic-survival')).toBe(2);
    expect(counts.get('short-challenge-trio')).toBe(1);
    expect(counts.get('short-road')).toBe(2);
    expect(counts.get('short-cultivation')).toBe(2);
    expect(counts.get('short-time-travel')).toBe(1);
    expect(counts.get('short-rivals')).toBe(1);
    expect(counts.get('short-comedy-live')).toBe(1);
    expect(counts.get('short-imagination')).toBe(2);
    expect(byId([rows[1]]).get('first-ai')).toBe(0);
    expect(byId([movie('甲', { kind: 'tv', tags: ['轻松搞笑'] })]).get('tv-comedy')).toBe(0);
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
  it('uses the known episode total and counts each short only once at length boundaries', () => {
    const items = [0, 30, 31, 299, 300, 499, 500, 999, 1000].map(total => ({ ...short(String(total)), total }));
    const counts = byId([...items, { ...items[6], total: 0 }, movie('长电影', { total: 1000 })]);
    expect(counts.get('short-thousand')).toBe(1);
    expect(counts.get('short-five-marathons')).toBe(3);
    expect(counts.get('short-length-variety')).toBe(4);
    expect(byId([{ ...short('missing'), total: 0 }]).get('short-length-variety')).toBe(0);
    expect(byId([short('1'), { ...short('1'), total: 1000 }]).get('short-thousand')).toBe(1);
  });
  it('tracks consecutive verified seasons and requires every season from the first through the finale', () => {
    const season = (index: number, key = 'album:100', finale = false) => ({
      ...short(key + ':' + index), title: '同名作品', shortSeason: { key, index, finale },
    });
    const one = season(1), two = season(2), three = season(3), four = season(4), five = season(5, 'album:100', true);
    expect(byId([two, three, four, five]).get('short-four-seasons')).toBe(4);
    expect(byId([two, three, four, five]).get('short-finale')).toBe(0);
    expect(byId([one, two, four, five, season(3, 'album:101')]).get('short-four-seasons')).toBe(2);
    expect(byId([five, four, three, two, one]).get('short-finale')).toBe(1);
    expect(byId([one, two, three, four, five, season(6)]).get('short-finale')).toBe(0);
    expect(byId([two, three, four, five, { ...three, seriesId: 'remake' }]).get('short-four-seasons')).toBe(2);
  });
  it('counts a run from season one and counts each qualifying series once', () => {
    const seasons = (key: string, start: number, length: number) => Array.from({ length }, (_, offset) => {
      const index = start + offset;
      return { ...short(key + ':' + index), title:'同名', shortSeason:{ key, index, finale:false } };
    });
    const rows = seasons('album:1', 1, 12);
    expect(byId([...rows, ...rows]).get('short-ten-seasons')).toBe(10);
    expect(byId(rows.slice(1)).get('short-ten-seasons')).toBe(0);
    expect(byId(rows.filter(row => row.shortSeason.index !== 5)).get('short-ten-seasons')).toBe(4);
    expect(byId([...rows, ...seasons('album:1', 15, 4)]).get('short-five-series')).toBe(1);
    expect(byId([...rows, ...seasons('album:2', 1, 3)]).get('short-five-series')).toBe(1);
    expect(byId(['1','2','3','4','5'].flatMap(key => seasons(key, 2, 4))).get('short-five-series')).toBe(5);
  });

  it('counts unique completed titles, exact tags and distinct roles', () => {
    const comics = Array.from({ length:99 }, (_, i) => short(String(i + 1), ['漫剧']));
    const counts = byId([...comics, ...comics, short('100',['AI剧','朝堂谋略','囤物资']), movie('真人剧')]);
    expect(counts.get('short-hundred')).toBe(100);
    expect(counts.get('short-comic-hundred')).toBe(99);
    expect(counts.get('short-dynasty')).toBe(1);
    expect(counts.get('short-stockpile')).toBe(0);
    const trio = short('1',['游戏世界','团队冒险','无限流']);
    expect(byId([trio,trio]).get('short-squad')).toBe(1);
    const mixed = byId([trio, short('2',['游戏世界','御兽','副本闯关']), short('3',['无限流','天灾求生','囤物资']),
      short('4',['真人剧','都市爱情']), short('5',['AI剧','爱情','古装']), short('6',['非御兽','闯关','朝堂谋略'])]);
    expect(mixed.get('short-squad')).toBe(3);
    for (const id of ['short-stockpile','short-live-love','short-beasts','short-dungeon']) expect(mixed.get(id)).toBe(1);
    expect(mixed.get('short-dynasty')).toBe(0);
    expect(canSyncAchievement('short-hundred')).toBe(false);
    expect(canSyncAchievement('short-hundred', ['short-hundred'])).toBe(true);
  });

  it('requires a supernatural theme alongside mysticism and counts each completed season once', () => {
    const first = { ...short('1', ['漫剧','玄学','神怪','降妖除魔']), title:'幽冥渡' };
    const second = short('2', ['都市','玄学','降妖除魔']);
    const rows = [first, first, second, short('3',['玄学','神怪']), short('4',['游戏世界','降妖除魔']),
      short('5',['玄学']), short('6',['神怪']), movie('幽冥渡', {tags:['玄学','神怪']})];
    expect(byId([first]).get('short-spirit-lantern')).toBe(1);
    expect(byId(rows).get('short-spirit-scroll')).toBe(3);
    expect(byId([...rows,short('7',second.tags),short('8',first.tags)]).get('short-spirit-scroll')).toBe(5);
    expect(canSyncAchievement('short-spirit-lantern')).toBe(false);
    expect(canSyncAchievement('short-spirit-scroll',['short-spirit-scroll'])).toBe(true);
  });

  it('uses distinct short dramas for the three challenges and respects the server catalog', () => {
    const compound = short('1', ['末世求生', '规则怪谈', '考试闯关']);
    expect(byId([compound, short('2', ['无限流', '高能生存'])]).get('short-challenge-trio')).toBe(1);
    expect(byId([compound, short('2', ['末日求生']), short('3', ['规则逃生'])]).get('short-challenge-trio')).toBe(3);
    expect(canSyncAchievement('short-fifty')).toBe(true);
    expect(canSyncAchievement('short-four-seasons')).toBe(false);
    expect(canSyncAchievement('short-four-seasons', ['short-four-seasons'])).toBe(true);
    expect(canSyncAchievement('unknown-badge', ['unknown-badge'])).toBe(false);
  });
});
