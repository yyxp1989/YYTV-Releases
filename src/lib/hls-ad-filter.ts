import bundled from './ad-filter-rules.json';
import { matchAdRule, validateAdRules } from './ad-rule-policy';

export const bundledAdRules = validateAdRules(bundled);
export interface AdInterval { start: number; end: number }
export interface AdFilterResult { content: string; removedSeconds: number; intervals: AdInterval[]; ruleVersion: number; reason: string }
interface Segment { index: number; uri: string; start: number; end: number; duration: number; time: number; key?: string; cue: boolean }
export interface AdGroup { index: number; segments: Segment[]; duration: number }
export interface AdAnalysis { content: string; lines: string[]; groups: AdGroup[]; segments: Segment[]; supported: boolean; probeable: boolean; mediaSequence: bigint }
const unchanged = (content: string, version: number, reason: string): AdFilterResult => ({ content, ruleVersion: version, removedSeconds: 0, intervals: [], reason });

/** Lossless analysis: keep source line ranges and original encryption sequence numbers. */
export function analyzeAdPlaylist(content: string): AdAnalysis {
  const lines = content.split(/\r?\n/), segments: Segment[] = [], groups: AdGroup[] = [];
  let group: AdGroup = { index: 0, segments: [], duration: 0 }, pending = -1, duration = 0, time = 0, key: string | undefined;
  let cueStart = -1;
  const encrypted = /#EXT-X-KEY:(?!METHOD=NONE(?:,|$))/m.test(content);
  const supported = /^\s*#EXTM3U/.test(content) && /#EXT-X-ENDLIST\b/.test(content) && !/#EXT-X-(?:STREAM-INF|BYTERANGE|PART:|SKIP:|I-FRAMES-ONLY|GAP)/.test(content);
  const probeable = supported && !encrypted && !/#EXT-X-MAP:/.test(content);
  const finish = () => { if (group.segments.length) { groups.push(group); group = { index: groups.length, segments: [], duration: 0 }; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '#EXT-X-DISCONTINUITY') finish();
    if (line.startsWith('#EXT-X-KEY:')) key = line.includes('METHOD=NONE') ? undefined : line;
    if (/^#EXT-X-CUE-OUT(?::|$)/.test(line)) cueStart = cueStart < 0 ? segments.length : -2;
    if (line === '#EXT-X-CUE-IN' && cueStart >= 0) {
      const block = segments.slice(cueStart);
      // Only paired and bounded cue blocks are evidence; never delete to the end after an unclosed cue.
      if (block.length && block.reduce((sum, s) => sum + s.duration, 0) <= 120) block.forEach(s => { s.cue = true; });
      cueStart = -1;
    }
    if (line.startsWith('#EXTINF:')) { pending = i; duration = Number(line.match(/^#EXTINF:([\d.]+)/)?.[1]); continue; }
    if (!line || line.startsWith('#')) continue;
    if (pending < 0 || !Number.isFinite(duration) || duration <= 0) return { content, lines, groups: [], segments: [], supported: false, probeable: false, mediaSequence: 0n };
    const segment = { index: segments.length, uri: line, start: pending, end: i, duration, time, key, cue: false };
    segments.push(segment); group.segments.push(segment); group.duration += duration; time += duration; pending = -1;
  }
  finish();
  const sequence = content.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)\s*$/m)?.[1] || '0';
  return { content, lines, groups, segments, supported: supported && segments.length > 0 && pending < 0, probeable, mediaSequence: BigInt(sequence) };
}

/**
 * PTS continuity approach inspired by OpenAni/Animeko (AGPL-3.0):
 * https://github.com/open-ani/animeko/blob/e4a9ef5731c5f9ad334357f4e387f3709f96f059/app/shared/app-data/src/commonMain/kotlin/domain/media/hls/HlsPtsContinuity.kt
 * YYTV additionally requires two verified main groups, dominant coverage and main content on both sides.
 * Duration alone never supplies a removal verdict. Unknown probes and the first group are retained.
 */
export function classifyAdPts(groups: AdGroup[], pts: (number | null)[]): Set<number> {
  if (groups.length !== pts.length || pts.filter(p => p !== null).length < 3) return new Set();
  const tolerance = 2, wrap = 2 ** 33 / 90000;
  const near = (value: number, low: number, high: number) => [-wrap, 0, wrap].some(shift => value + shift >= low - tolerance && value + shift <= high + tolerance);
  let best = new Set<number>(), bestCoverage = 0;
  for (let anchor = 0; anchor < groups.length; anchor++) {
    if (pts[anchor] === null) continue;
    const chain = new Set([anchor]); let covered = groups[anchor].duration;
    let cursor = pts[anchor]! + groups[anchor].duration, unknown = 0;
    for (let i = anchor + 1; i < groups.length; i++) {
      if (pts[i] === null) { unknown += groups[i].duration; continue; }
      if (near(pts[i]!, cursor, cursor + unknown)) { chain.add(i); covered += groups[i].duration; cursor = pts[i]! + groups[i].duration; unknown = 0; }
    }
    cursor = pts[anchor]!; unknown = 0;
    for (let i = anchor - 1; i >= 0; i--) {
      if (pts[i] === null) { unknown += groups[i].duration; continue; }
      const end = pts[i]! + groups[i].duration;
      if (near(end, cursor - unknown, cursor)) { chain.add(i); covered += groups[i].duration; cursor = pts[i]!; unknown = 0; }
    }
    if (covered > bestCoverage) { best = chain; bestCoverage = covered; }
  }
  const total = groups.reduce((sum, g, i) => sum + (pts[i] === null ? 0 : g.duration), 0);
  if (best.size < 2 || bestCoverage < total * 0.7) return new Set();
  const candidates = new Set<number>();
  for (let i = 1; i < groups.length - 1; i++) {
    if (pts[i] === null || best.has(i)) continue;
    if (pts[i]! >= 0 && pts[i]! <= 10 || candidates.has(i - 1) && near(pts[i]!, pts[i - 1]! + groups[i - 1].duration, pts[i - 1]! + groups[i - 1].duration)) candidates.add(i);
  }
  const removed = new Set<number>();
  for (let i = 1; i < groups.length - 1; i++) {
    if (!candidates.has(i)) continue;
    const run: number[] = []; let seconds = 0;
    while (candidates.has(i)) { run.push(i); seconds += groups[i].duration; i++; }
    if (seconds <= 60 && [...best].some(n => n < run[0]) && [...best].some(n => n > run.at(-1)!)) run.forEach(n => removed.add(n));
  }
  return removed;
}

export function applyAdFilter(analysis: AdAnalysis, base: string, source = '', rules = bundledAdRules, pts: (number | null)[] = []): AdFilterResult {
  if (!analysis.supported) return unchanged(analysis.content, rules.version, 'unsupported');
  const ptsAds = analysis.probeable ? classifyAdPts(analysis.groups, pts) : new Set<number>();
  const removed = new Set<number>();
  for (const group of analysis.groups) {
    const actions = group.segments.map(s => matchAdRule(s.uri, base, source, rules));
    if (actions.includes('keep')) continue;
    if (actions.every(a => a === 'remove') || group.segments.every(s => s.cue) || ptsAds.has(group.index)) group.segments.forEach(s => removed.add(s.index));
  }
  if (!removed.size || removed.size === analysis.segments.length) return unchanged(analysis.content, rules.version, 'no_confident_ad');
  // Other encryption schemes cannot safely preserve implicit sequence semantics here.
  if (analysis.segments.some(s => s.key && !/^#EXT-X-KEY:METHOD=AES-128,/.test(s.key))) return unchanged(analysis.content, rules.version, 'unsupported_encryption');
  const drop = new Set<number>();
  for (const group of analysis.groups) {
    if (group.segments.every(s => removed.has(s.index))) {
      const start = group.segments[0].start;
      let boundary = start - 1;
      while (boundary >= 0 && analysis.lines[boundary].trim() !== '#EXT-X-DISCONTINUITY' && analysis.lines[boundary].trim().startsWith('#')) boundary--;
      if (boundary >= 0 && analysis.lines[boundary].trim() === '#EXT-X-DISCONTINUITY') drop.add(boundary);
    }
    group.segments.filter(s => removed.has(s.index)).forEach(s => { for (let l = s.start; l <= s.end; l++) if (!/^#EXT-X-(?:KEY|MAP):/.test(analysis.lines[l].trim())) drop.add(l); });
  }
  const starts = new Map(analysis.segments.map(s => [s.start, s]));
  const out: string[] = []; let seen = false, pendingDisc = false;
  for (let i = 0; i < analysis.lines.length; i++) {
    if (drop.has(i)) continue;
    const line = analysis.lines[i], trimmed = line.trim();
    if (/^#EXT-X-CUE-(?:OUT|IN)(?::|$)/.test(trimmed)) continue;
    if (trimmed === '#EXT-X-DISCONTINUITY') { pendingDisc = seen; continue; }
    const segment = starts.get(i);
    if (segment && !removed.has(segment.index)) {
      if (pendingDisc) { out.push('#EXT-X-DISCONTINUITY'); pendingDisc = false; }
      if (segment.key && !/\bIV=/.test(segment.key)) out.push(`${segment.key},IV=0x${(analysis.mediaSequence + BigInt(segment.index)).toString(16).padStart(32, '0')}`);
      seen = true;
    }
    out.push(line);
  }
  const intervals = analysis.segments.filter(s => removed.has(s.index)).map(s => ({ start: s.time, end: s.time + s.duration }));
  const content = out.join('\n');
  if (!analyzeAdPlaylist(content).supported) return unchanged(analysis.content, rules.version, 'invalid_result');
  return { content, intervals, removedSeconds: intervals.reduce((sum, x) => sum + x.end - x.start, 0), ruleVersion: rules.version, reason: ptsAds.size ? 'rules_and_pts' : 'rules' };
}

export function originalPosition(filtered: number, intervals: AdInterval[]): number {
  let position = Math.max(0, filtered), removed = 0;
  for (const interval of intervals) {
    if (filtered + 0.001 < interval.start - removed) break;
    position += interval.end - interval.start; removed += interval.end - interval.start;
  }
  return position;
}

/** Read video PES PTS only; missing, scrambled or malformed packets are inconclusive. */
export function firstVideoPts(bytes: Uint8Array): number | null {
  for (let offset = 0; offset < Math.min(188, bytes.length); offset++) {
    if (bytes[offset] !== 0x47 || offset + 188 < bytes.length && bytes[offset + 188] !== 0x47) continue;
    for (let p = offset; p + 188 <= bytes.length; p += 188) {
      if (bytes[p] !== 0x47 || bytes[p + 1] & 0x80 || !(bytes[p + 1] & 0x40) || bytes[p + 3] & 0xc0) continue;
      const mode = (bytes[p + 3] >> 4) & 3;
      if (mode !== 1 && mode !== 3) continue;
      const start = p + 4 + (mode === 3 ? bytes[p + 4] + 1 : 0);
      if (start + 14 > p + 188 || bytes[start] !== 0 || bytes[start + 1] !== 0 || bytes[start + 2] !== 1 || bytes[start + 3] < 0xe0 || bytes[start + 3] > 0xef || !(bytes[start + 7] & 0x80) || bytes[start + 8] < 5) continue;
      const b = bytes.subarray(start + 9, start + 14);
      if (!((b[0] & 1) && (b[2] & 1) && (b[4] & 1)) || ![2, 3].includes(b[0] >> 4)) continue;
      const ticks = ((b[0] >> 1) & 7) * 2 ** 30 + b[1] * 2 ** 22 + (b[2] >> 1) * 2 ** 15 + b[3] * 2 ** 7 + (b[4] >> 1);
      return ticks / 90000;
    }
    return null;
  }
  return null;
}
