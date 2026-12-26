import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeAdPlaylist, applyAdFilter, bundledAdRules, firstVideoPts, originalPosition } from './hls-ad-filter';
import { filterWithPts } from './hls-ad-service';
import { matchAdRule, validateAdRules } from './ad-rule-policy';

const base = 'https://cdn.example/series/index.m3u8';
function playlist(durations = [300, 20, 300], names = ['a.ts', 'b.ts', 'c.ts']) {
  return ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:300', ...durations.flatMap((d, i) => [...(i ? ['#EXT-X-DISCONTINUITY'] : []), `#EXTINF:${d},`, names[i]]), '#EXT-X-ENDLIST'].join('\n');
}
const filter = (content: string, pts?: (number | null)[]) => applyAdFilter(analyzeAdPlaylist(content), base, '', bundledAdRules, pts);
afterEach(() => vi.useRealTimers());

describe('conservative HLS advertisement filtering', () => {
  it('keeps a short real scene, and never classifies by duration alone', () => {
    const content = playlist([300, 4, 300]);
    expect(filter(content).content).toBe(content);
    expect(filter(content, [100, 400, 404]).content).toBe(content);
  });
  it.each(['电影', '剧集', '动漫'])('filters an independent insertion for %s without category metadata', () => {
    const result = filter(playlist(), [100, 1.47, 400]);
    expect(result.removedSeconds).toBe(20); expect(result.content).not.toContain('b.ts');
    expect(result.content).toContain('a.ts'); expect(result.content).toContain('c.ts');
    expect(result.content.match(/#EXT-X-DISCONTINUITY/g)).toHaveLength(1);
    expect(originalPosition(310, result.intervals)).toBe(330);
  });
  it('keeps a cut-out next-episode preview whose timestamp is not a fresh encode', () => {
    const content = playlist(); expect(filter(content, [100, 1253, 400]).content).toBe(content);
  });
  it('keeps failed probes, first groups and long independent sections', () => {
    for (const pts of [[100, null, 400], [1.47, 100, 120]]) expect(filter(playlist(), pts).removedSeconds).toBe(0);
    expect(filter(playlist([300, 65, 300]), [100, 1.47, 400]).removedSeconds).toBe(0);
  });
  it('handles an insertion split into adjacent groups', () => {
    const result = filter(playlist([300, 10, 10, 300], ['a.ts', 'b.ts', 'c.ts', 'd.ts']), [100, 1.47, 11.47, 400]);
    expect(result.removedSeconds).toBe(20); expect(result.content).not.toContain('b.ts'); expect(result.content).not.toContain('c.ts');
  });
  it('does not turn dense normal packaging into ads', () => {
    const durations = Array(30).fill(4), names = durations.map((_, i) => `s${i}.ts`);
    const content = playlist(durations, names);
    expect(filter(content, durations.map((_, i) => 100 + i * 4)).content).toBe(content);
  });
  it('decodes same-origin proxy URLs before matching exact path signatures', () => {
    const url = '/api/proxy?url=' + encodeURIComponent('https://cdn.example/ads/insert.ts');
    const result = filter(playlist(undefined, ['a.ts', url, 'c.ts']));
    expect(result.removedSeconds).toBe(20); expect(result.content).not.toContain('insert.ts');
    expect(matchAdRule('https://cdn.example/advertorial.ts', base, '', bundledAdRules)).toBeUndefined();
  });
  it('keeps a mixed group and never removes the entire video', () => {
    const mixed = playlist().replace('b.ts', '/ads/b.ts\n#EXTINF:2,\nreal.ts');
    expect(filter(mixed).content).toBe(mixed);
    const all = playlist(undefined, ['/ads/a.ts', '/ads/b.ts', '/ads/c.ts']); expect(filter(all).content).toBe(all);
  });
  it('applies source/host scopes and keep rules before PTS decisions', () => {
    const rules = validateAdRules({ ...bundledAdRules, rules: [{ id: 'specific', action: 'remove', sources: ['baofeng'], hosts: ['cdn.example'], pathSegments: ['promo'] }] });
    const content = playlist(undefined, ['a.ts', '/promo/b.ts', 'c.ts']), analysis = analyzeAdPlaylist(content);
    expect(applyAdFilter(analysis, base, 'other', rules).removedSeconds).toBe(0);
    expect(applyAdFilter(analysis, base, 'baofeng', rules).removedSeconds).toBe(20);
    const keep = validateAdRules({ ...rules, rules: [{ id: 'keep', action: 'keep', pathSegments: ['promo'] }] });
    expect(applyAdFilter(analysis, base, '', keep, [100, 1.47, 400]).removedSeconds).toBe(0);
  });
  it('only treats paired bounded cue tags as evidence', () => {
    const paired = playlist().replace('#EXTINF:20,', '#EXT-X-CUE-OUT:20\n#EXTINF:20,').replace('b.ts', 'b.ts\n#EXT-X-CUE-IN');
    expect(filter(paired).removedSeconds).toBe(20);
    const unpaired = paired.replace('\n#EXT-X-CUE-IN', ''); expect(filter(unpaired).content).toBe(unpaired);
  });
  it('keeps live, master, byte-range and incomplete playlists intact', () => {
    const content = playlist(undefined, ['a.ts', '/ads/b.ts', 'c.ts']);
    for (const value of [content.replace('#EXT-X-ENDLIST', ''), content.replace('#EXTINF:20,', '#EXT-X-BYTERANGE:100@0\n#EXTINF:20,'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\na.m3u8', content.replace('#EXT-X-ENDLIST', '#EXTINF:4,')]) expect(filter(value).content).toBe(value);
  });
  it('preserves key/map state and the original implicit AES IV sequence', () => {
    const content = playlist(undefined, ['a.ts', '/ads/b.ts', 'c.ts']).replace('#EXT-X-VERSION:3', '#EXT-X-VERSION:3\n#EXT-X-MEDIA-SEQUENCE:40\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXT-X-MAP:URI="init.mp4"');
    const result = filter(content, [100, 1.47, 400]);
    expect(result.removedSeconds).toBe(20); expect(result.content).toContain('IV=0x00000000000000000000000000000028'); expect(result.content).toContain('IV=0x0000000000000000000000000000002a'); expect(result.content).toContain('init.mp4');
    const unknown = content.replace('/ads/b.ts', 'b.ts'); expect(filter(unknown, [100, 1.47, 400]).content).toBe(unknown);
  });
  it('skips network probing for encrypted, byte-range and very dense playlists', async () => {
    const probe = vi.fn();
    for (const content of [playlist().replace('#EXTM3U', '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"'), playlist().replace('#EXTINF:20,', '#EXT-X-BYTERANGE:20@0\n#EXTINF:20,'), playlist(Array(65).fill(4), Array(65).fill('x.ts'))]) await filterWithPts(content, base, '', bundledAdRules, probe);
    expect(probe).not.toHaveBeenCalled();
  });
  it('uses a bounded probe deadline and retains evidence-free groups on timeout', async () => {
    vi.useFakeTimers();
    const content = playlist(), pending = filterWithPts(content, base, '', bundledAdRules, () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(2501);
    expect((await pending).content).toBe(content);
  });
});

export function tsFixture(seconds: number, video = true): Uint8Array {
  const bytes = new Uint8Array(188 * 2).fill(0xff); bytes[0] = bytes[188] = 0x47;
  bytes[1] = 0x41; bytes[2] = 0; bytes[3] = 0x10; bytes[189] = 0x01; bytes[191] = 0x10;
  const p = 4, ticks = Math.round(seconds * 90000);
  bytes.set([0, 0, 1, video ? 0xe0 : 0xc0, 0, 0, 0x80, 0x80, 5], p);
  bytes.set([0x21 | (Math.floor(ticks / 2 ** 30) & 7) << 1, Math.floor(ticks / 2 ** 22) & 255, ((Math.floor(ticks / 2 ** 15) & 127) << 1) | 1, Math.floor(ticks / 2 ** 7) & 255, ((ticks & 127) << 1) | 1], p + 9);
  return bytes;
}
it('decodes 33-bit video PTS and ignores audio, encryption and malformed markers', () => {
  expect(firstVideoPts(tsFixture(45000))).toBe(45000); expect(firstVideoPts(tsFixture(1.47))).toBe(1.47);
  expect(firstVideoPts(tsFixture(20, false))).toBeNull();
  const scrambled = tsFixture(20); scrambled[3] |= 0x80; expect(firstVideoPts(scrambled)).toBeNull();
  const malformed = tsFixture(20); malformed[17] &= 0xfe; expect(firstVideoPts(malformed)).toBeNull();
});
