import { describe, expect, it } from 'vitest';
import { hgDetailToVideoDetail, hgItemsToSearchResults, hgPlaybackResult, isHgEpisodeReference, parseHgReference, hgEpisodeReference } from './hg-mapping';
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
      episodes: [{ ep_num: 10, title: '第10集' }, { ep_num: 2 }, { ep_num: 1, title: '第1集' }],
    };
    const mapped = hgDetailToVideoDetail(detail, source);
    expect(mapped?.episodes).toHaveLength(3);
    expect(mapped?.episodeLabels).toEqual(['第1集', '第2集', '第10集']);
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
    expect(rows[0]).toMatchObject({ vodId: '12', name: '样例', sourceKey: 'hg_1', remarks: '共 2 集' });
  });

  it('成人来源使搜索与详情使用同一分类，优先识别片目频道', () => {
    const adultSource = { ...source, hg: { ...source.hg, channels: [
      { id: 'ai-duanju', label: 'AI成人短剧', kind: 'video' },
      { id: 'ai-manju', label: 'AI成人漫剧', kind: 'video' },
    ] } };
    const item = { id: 12, title: '样例', channel_id: 'ai-manju', tags: ['奇幻'] };
    expect(hgItemsToSearchResults([item], adultSource)[0]).toMatchObject({ isAdult: true, typeName: 'AI成人漫剧' });
    expect(hgDetailToVideoDetail({ ...item, episodes: [{ ep_num: 1 }] }, adultSource)?.videoInfo)
      .toMatchObject({ isAdult: true, typeName: 'AI成人漫剧' });
    expect(hgItemsToSearchResults([{ id: 13, title: '原创样例' }], adultSource)[0]).toMatchObject({ isAdult: true, typeName: '短剧' });
  });

  it('播放地址优先 main，并带出 CDN 鉴权头', () => {
    expect(hgPlaybackResult({
      mode: 1, cdn: { authKey: 'x-cdn-auth', authValue: 'secret' },
      streams: { main: 'https://cdn.example/a.m3u8?x=1', hevc: 'https://cdn.example/b.m3u8' },
    })).toEqual({ url: 'https://cdn.example/a.m3u8?x=1', headers: { 'x-cdn-auth': 'secret' }, isHls: true });
    expect(hgPlaybackResult({ streams: { main: 'https://cdn.example/v.mp4' } })?.isHls).toBe(false);
    expect(hgPlaybackResult({ streams: {} })).toBeNull();
  });
});
