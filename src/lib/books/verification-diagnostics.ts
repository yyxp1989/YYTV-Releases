import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { BookSession } from './verification-session';
import type { BookAutomaticOutcome } from './verification-reason';

const outcomes: BookAutomaticOutcome[] = ['accepted', 'unrecognized', 'model-error', 'rejected'];
interface Diagnostic { key: string; runs: number; outcomes: Record<BookAutomaticOutcome, number>; last: { checkedAt: number; outcome: BookAutomaticOutcome; attempts: number; submissions: number } }
const tails = new Map<string, Promise<void>>();
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER ? value : 0;
/** Bounded aggregate counts only: no images, answers, URLs, Cookie or raw exception messages. */
export async function recordBookVerification(session: Pick<BookSession, 'directory' | 'key'>, results: BookAutomaticOutcome[]): Promise<void> {
  if (!results.length || results.length > 2 || !/^[a-f0-9]{64}$/.test(session.key)) return;
  const file = path.join(session.directory, 'diagnostics-v1.json');
  const job = (tails.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    let sources: Diagnostic[] = [];
    try {
      if ((await fs.stat(file)).size <= 128 * 1024) {
        const saved = JSON.parse(await fs.readFile(file, 'utf8'));
        if (saved.version === 1 && Array.isArray(saved.sources)) sources = saved.sources.slice(-128).filter((r: Diagnostic) => r && /^[a-f0-9]{64}$/.test(r.key)).map((r: Diagnostic) => ({ key: r.key, runs: count(r.runs), outcomes: Object.fromEntries(outcomes.map(o => [o, count(r.outcomes?.[o])])) as Record<BookAutomaticOutcome, number>, last: { checkedAt: count(r.last?.checkedAt), outcome: outcomes.includes(r.last?.outcome) ? r.last.outcome : 'unrecognized', attempts: Math.min(2, count(r.last?.attempts)), submissions: Math.min(2, count(r.last?.submissions)) } }));
      }
    } catch { /* Missing or invalid diagnostic data never changes the reading session. */ }
    const previous = sources.find(r => r.key === session.key), totals = Object.fromEntries(outcomes.map(o => [o, count(previous?.outcomes[o])])) as Record<BookAutomaticOutcome, number>;
    for (const result of results) totals[result]++;
    sources = sources.filter(r => r.key !== session.key).slice(-127);
    sources.push({ key: session.key, runs: count(previous?.runs) + 1, outcomes: totals, last: { checkedAt: Date.now(), outcome: results.at(-1)!, attempts: results.length, submissions: results.filter(r => r === 'accepted' || r === 'rejected').length } });
    await fs.mkdir(session.directory, { recursive: true, mode: 0o700 });
    const temporary = file + '.' + crypto.randomUUID();
    try { await fs.writeFile(temporary, JSON.stringify({ version: 1, sources }), { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, file); }
    finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
  });
  tails.set(file, job);
  try { await job; } catch { /* Diagnostic write failures must not block reading or manual verification. */ }
  finally { if (tails.get(file) === job) tails.delete(file); }
}
