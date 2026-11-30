import { createHash } from 'node:crypto';
import { fetchUpstream } from './fetch-utils';
import { originalMediaUrl, matchAdRule, type AdRuleSet } from './ad-rule-policy';
import { analyzeAdPlaylist, applyAdFilter, firstVideoPts, type AdFilterResult, type AdGroup } from './hls-ad-filter';
import { adRuleStore } from './ad-rule-store';

const PROBE_BYTES = 2048, BUDGET_MS = 2500, MAX_GROUPS = 64;
const results = new Map<string, { expires: number; result: Promise<AdFilterResult> }>();
let active = 0;
const waiters: (() => void)[] = [];
async function slot(signal: AbortSignal): Promise<() => void> {
  if (active >= 8) await new Promise<void>((resolve, reject) => {
    const wake = () => { signal.removeEventListener('abort', cancel); resolve(); };
    const cancel = () => { const index = waiters.indexOf(wake); if (index >= 0) waiters.splice(index, 1); reject(new Error('aborted')); };
    if (signal.aborted) { reject(new Error('aborted')); return; }
    waiters.push(wake); signal.addEventListener('abort', cancel, { once: true });
  });
  else active++;
  return () => { const next = waiters.shift(); if (next) next(); else active--; };
}

export async function probeAdPts(uri: string, signal: AbortSignal): Promise<number | null> {
  let release: (() => void) | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    release = await slot(signal);
    if (signal.aborted) return null;
    const res = await fetchUpstream(uri, { signal, timeoutMs: BUDGET_MS, headers: { Range: `bytes=0-${PROBE_BYTES - 1}`, Accept: '*/*' } });
    if (![200, 206].includes(res.status) || !res.body) { await res.body?.cancel(); return null; }
    if (res.status === 206 && !/^bytes 0-\d+\//i.test(res.headers.get('content-range') || '')) { await res.body.cancel(); return null; }
    reader = res.body.getReader(); const head = new Uint8Array(PROBE_BYTES); let length = 0;
    while (length < head.length) {
      const { done, value } = await reader.read(); if (done) break;
      const count = Math.min(value.length, head.length - length); head.set(value.subarray(0, count), length); length += count;
    }
    return firstVideoPts(head.subarray(0, length));
  } catch { return null; }
  finally { await reader?.cancel().catch(() => {}); release?.(); }
}

export async function filterWithPts(content: string, base: string, source: string, rules: AdRuleSet, probe: (uri: string, signal: AbortSignal) => Promise<number | null> = probeAdPts, signal?: AbortSignal): Promise<AdFilterResult> {
  const analysis = analyzeAdPlaylist(content);
  const known = applyAdFilter(analysis, base, source, rules);
  if (!analysis.probeable || analysis.groups.length < 3 || analysis.groups.length > MAX_GROUPS) return known;
  // All groups use the original playlist; a known-rule deletion must not change the evidence for the PTS classifier.
  const controller = new AbortController(), combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const pts: (number | null)[] = analysis.groups.map(() => null);
  const timer = setTimeout(() => controller.abort(), BUDGET_MS);
  const byUri = new Map<string, Promise<number | null>>();
  const groupUrl = (g: AdGroup) => originalMediaUrl(g.segments[0].uri, originalMediaUrl(base)?.href || base)?.href;
  try {
    await Promise.race([
      Promise.all(analysis.groups.map(async (group, i) => {
        if (group.segments.every(s => s.cue || matchAdRule(s.uri, base, source, rules) === 'remove')) return;
        const uri = groupUrl(group); if (!uri || combined.aborted) return;
        let job = byUri.get(uri);
        if (!job) { job = probe(uri, combined).catch(() => null); byUri.set(uri, job); }
        const value = await job;
        if (!combined.aborted && value !== null && Number.isFinite(value) && value >= 0) pts[i] = value;
      })),
      new Promise<void>(resolve => { if (combined.aborted) resolve(); else combined.addEventListener('abort', () => resolve(), { once: true }); }),
    ]);
    return applyAdFilter(analysis, base, source, rules, pts);
  } finally { clearTimeout(timer); controller.abort(); }
}

export async function prepareAdPlaylist(content: string, base: string, source = ''): Promise<AdFilterResult> {
  const rules = await adRuleStore.get(); void adRuleStore.refresh();
  const key = createHash('sha256').update(JSON.stringify([content, base, source, rules.version])).digest('hex');
  const cached = results.get(key); if (cached && cached.expires > Date.now()) return cached.result;
  const result = filterWithPts(content, base, source, rules);
  results.set(key, { expires: Date.now() + 5 * 60 * 1000, result });
  while (results.size > 100) results.delete(results.keys().next().value!);
  return result;
}
