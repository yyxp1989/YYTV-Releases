import { expect, it } from 'vitest';
import { playbackFormat } from './playback-format';
it('chooses native MP4 playback for signed direct and proxied URLs while retaining HLS behavior', () => {
  const mp4 = 'https://cdn.example/episode.MP4?signature=a.m3u8';
  expect(playbackFormat(mp4)).toBe('mp4');
  expect(playbackFormat('/api/proxy?url=' + encodeURIComponent(mp4))).toBe('mp4');
  expect(playbackFormat('/api/proxy?url=' + encodeURIComponent('https://cdn.example/playlist.m3u8?file=mp4'))).toBe('hls');
  expect(playbackFormat('https://cdn.example/file.mp4.m3u8')).toBe('hls');
});
