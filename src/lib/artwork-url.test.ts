import { expect, it } from 'vitest';
import { artworkUrl } from './artwork-url';
import { parseDetail, parseSearchList } from './cms-parser';

it('resolves protocol-relative and site-relative CMS artwork at the source boundary', () => {
  const source = { key: 'a', name: 'A', url: 'https://source.example/api/vod' };
  const data = { list: [{ vod_name: 'Film', vod_pic: '/upload/cover.jpg', vod_play_url: '正片$https://video.example/1.m3u8' }] };
  expect(parseSearchList(data, source)[0].pic).toBe('https://source.example/upload/cover.jpg');
  expect(parseDetail(data, source).videoInfo.cover).toBe('https://source.example/upload/cover.jpg');
  expect(artworkUrl('//images.example/cover.jpg')).toBe('https://images.example/cover.jpg');
  expect(artworkUrl('//images.example/cover.jpg', 'http://source.example/api')).toBe('http://images.example/cover.jpg');
});
it('leaves unusable optional artwork unset rather than poisoning shared records', () => {
  for (const value of ['javascript:alert(1)', 'file:///tmp/a', 'data:image/png;base64,x', '/unknown-base.jpg', '', 'https://x/' + 'a'.repeat(8200)]) expect(artworkUrl(value)).toBeUndefined();
});
