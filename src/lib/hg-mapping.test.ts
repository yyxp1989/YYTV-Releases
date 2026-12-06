import { describe, expect, it } from 'vitest';
import { hgDetailToVideoDetail, hgItemsToSearchResults, hgPlaybackResult, hgRankItems } from './hg-mapping';
import { hgEpisodeReference, isHgEpisodeReference, parseHgReference } from './hg-episode-reference';
import type { HgDetail } from './hg-edge';

const source = {
  key: 'hg_1', name: '黄果短剧', url: 'https://fastly.jsdelivr.net/npm/hghg-src@latest/hg.json',
  hg: { id: 'com.hghubx.huangguo', version: '1.0.8', apiVersion: '1', origin: 'https://huangguoai.com', name: '黄果短剧', channels: [] },
};

describe('hg 源映射', () => {
  it('剧集引用可逆，携带源地址与 origin', () => {
    const reference = hgEpisodeReference(source, source.hg, '12', 3);
    expect(isHgEpisodeReference(reference)).toBe(true);
    expect(parseHgReference(reference)).toEqual({ url: source.url, origin: 'https://huangguoai.com', id: '12', ep: 3 });
    expect(parseHgReference('/api/detail?x=1')).toBeNull();
  });

  it('详情按集号排序并生成引用', () => {
    const detail: HgDetail = {
      id: 12, title: '样例', cover: 'https://img.example/c.jpg', total_episodes: 3, tags: ['短剧'],
      episodes: [{ ep_num: 10, title: '故事开始', duration: 77 }, { ep_num: 2 }, { ep_num: 1, title: '故事继续', duration: 207 }, { ep_num: 2 }, { ep_num: 0 }],
    };
    const mapped = hgDetailToVideoDetail(detail, source);
    expect(mapped?.episodes).toHaveLength(3);
    expect(mapped?.episodeLabels).toEqual(['第1集', '第2集', '第10集']);
    expect(mapped?.episodeDurations).toEqual([207, null, 77]);
    expect(mapped?.episodes.map(ref => parseHgReference(ref!)?.ep)).toEqual([1, 2, 10]);
    expect(mapped?.videoInfo).toMatchObject({ title: '样例', sourceKey: 'hg_1', sourceName: '黄果短剧', totalEpisodes: 3, typeName: '短剧' });
  });

  it('详情缺 id 或没有分集时返回 null', () => {
    expect(hgDetailToVideoDetail({ id: 'x', episodes: [{ ep_num: 1 }] } as unknown as HgDetail, source)).toBeNull();
    expect(hgDetailToVideoDetail({ id: 1, episodes: [] } as unknown as HgDetail, source)).toBeNull();
  });

  it('搜索项保留源信息与集数', () => {
    const rows = hgItemsToSearchResults([
      { id: 12, title: '样例', cover: 'https://img.example/c.jpg', episode_count: 2 },
      { id: 'bad', title: '坏数据' },
    ], source);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ vodId: '12', name: '样例', sourceKey: 'hg_1', remarks: '更新至 2 集', totalEpisodes: undefined });
  });

  it('展示真实片源元信息并保留已更新集数和计划总集数的区别', () => {
    const base = {
      id: 12, title: '样例', tags: ['奇幻', '都市'], author: { name: '样例创作者' },
      description: '<p>样例简介</p>', actors: ['主演甲', { name: '主演乙' }, '主演甲'],
      duration: '207', created_at: '2026-08-07 19:16:47', last_ep_at: 1796029911, score: 9.5,
      total_episodes: 10, episode_count: 3, is_finished: false, is_original: 1, is_hot: 1,
      hot: 120, like_count: 30, collect_count: 0, total_collect: 90, comment_count: 4,
    };
    const search = hgItemsToSearchResults([base], source)[0];
    expect(search).toMatchObject({ desc: '样例简介', actor: '主演甲 / 主演乙', remarks: '更新至 3 集', totalEpisodes: 10, isEnd: false,
      hgMetadata: { tags: ['奇幻', '都市'], author: '样例创作者', durationSeconds: 207,
        createdDate: '2026-08-07', lastEpisodeDate: '2026-11-30', score: 9.5, original: true, hot: true,
        availableEpisodes: 3, counts: { popularity: 120, likes: 30, collections: 0, comments: 4 } } });
    const detail = hgDetailToVideoDetail({ ...base, episodes: [{ ep_num: 1 }],
      tag_links: [{ name: '奇幻', url: '/tag/qihuan/' }, { name: '校园', url: '/tag/xiaoyuan/' }],
      counts: { hot: 200, like: 50, collect: 14, comment: 6 } }, source);
    expect(detail?.videoInfo.hgMetadata).toMatchObject({ tags: ['奇幻', '校园', '都市'], counts: { popularity: 200, likes: 50, collections: 14, comments: 6 } });
  });

  it('成人来源使搜索与详情使用同一分类，优先识别片目频道', () => {
    const adultSource = { ...source, hg: { ...source.hg, channels: [
      { id: 'ai-duanju', label: 'AI成人短剧', kind: 'video' },
      { id: 'ai-manju', label: 'AI成人漫剧', kind: 'video' },
      { id: '7', label: '影片', kind: 'video' },
    ] } };
    const item = { id: 12, title: '样例', channel_id: 'ai-manju', tags: ['奇幻'] };
    expect(hgItemsToSearchResults([item], adultSource)[0]).toMatchObject({ isAdult: true, typeName: 'AI成人漫剧' });
    expect(hgDetailToVideoDetail({ ...item, episodes: [{ ep_num: 1 }] }, adultSource)?.videoInfo)
      .toMatchObject({ isAdult: true, typeName: 'AI成人漫剧' });
    expect(hgItemsToSearchResults([{ id: 13, title: '原创样例' }], adultSource)[0]).toMatchObject({ isAdult: true, typeName: '短剧' });
    expect(hgItemsToSearchResults([{ id: 14, title: '样例影片', channel_id: 7 }, { id: 15, title: '样例动漫', cate_name: '里番' }], adultSource)
      .map(row => row.typeName)).toEqual(['影片', '里番']);
  });

  it('播放地址优先 main，并带出 CDN 鉴权头', () => {
    expect(hgPlaybackResult({
      mode: 1, cdn: { authKey: 'x-cdn-auth', authValue: 'secret' },
      streams: { main: 'https://cdn.example/a.m3u8?x=1', hevc: 'https://cdn.example/b.m3u8' },
    })).toEqual({ url: 'https://cdn.example/a.m3u8?x=1', headers: { 'x-cdn-auth': 'secret' }, isHls: true });
    expect(hgPlaybackResult({ streams: { main: 'https://cdn.example/v.mp4' } })?.isHls).toBe(false);
    expect(hgPlaybackResult({ streams: {} })).toBeNull();
  });

  it('榜单映射使用影片 ID 和上游原始名次，保留并列项与片目标签', () => {
    const data = [
      { video_id: 7, rank: 9, title: '样例短片', cate_name: '短剧', tags: ['都市'], episode_count: 4, is_finished: true },
      { video_id: 1, rank: 2, title: '样例', cate_name: '漫剧', tags: ['奇幻'], metric_value: 6.2,
        cover: 'https://img.example/cover.jpg', metrics: { play: 100, like: 5 }, score: 8.9 },
      { video_id: 2, rank: 2, title: '另一条并列片目', cate_name: '短剧' },
      { video_id: 1, rank: 10, title: '重复片目' },
      { video_id: 11, title: '缺少名次' },
    ];
    const entries = hgRankItems(data, { ...source, adultOnly: true });
    expect(entries.map(({ position, item }) => [position, item.vodId])).toEqual([[2, '1'], [2, '2'], [9, '7']]);
    expect(entries[0]).toMatchObject({ metricValue: 6.2,
      item: { typeName: '漫剧', pic: 'https://img.example/cover.jpg', hgMetadata: { tags: ['奇幻'], counts: { plays: 100, likes: 5 } } } });
    expect(hgRankItems(data, source)).toEqual([]);
  });
});
