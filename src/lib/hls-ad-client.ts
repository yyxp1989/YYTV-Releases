import { analyzeAdPlaylist, applyAdFilter, type AdFilterResult } from './hls-ad-filter';
import { documentBaseURI, makeAbsolute } from './m3u8';

/** Shared by playback, prefetch and downloads. Failure keeps conservative local rules. */
export async function filterPlaybackPlaylist(content: string, url: string, source = '', signal?: AbortSignal): Promise<AdFilterResult> {
  const base = makeAbsolute(url, documentBaseURI()), analysis = analyzeAdPlaylist(content);
  if (!analysis.supported || analysis.groups.length < 2) return applyAdFilter(analysis, base, source);
  try {
    const response = await fetch('/api/playback/filter', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, url: base, source }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new Error('filter unavailable');
    const result = await response.json() as AdFilterResult;
    if (typeof result.content !== 'string' || result.content.length > content.length * 4 + 65536 || !analyzeAdPlaylist(result.content).supported || !Array.isArray(result.intervals) || result.intervals.some(x => !Number.isFinite(x.start) || !Number.isFinite(x.end) || x.start < 0 || x.end <= x.start) || !Number.isFinite(result.removedSeconds)) throw new Error('invalid filter result');
    return result;
  } catch {
    return applyAdFilter(analysis, base, source);
  }
}
