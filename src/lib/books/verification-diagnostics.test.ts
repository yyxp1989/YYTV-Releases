import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { recordBookVerification } from './verification-diagnostics';
let directory: string;
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-ocr-diagnostics-')); });
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });
it('serializes concurrent count updates without mixing source keys or keeping image/answer data', async () => {
  const a = { directory, key: 'a'.repeat(64) }, b = { directory, key: 'b'.repeat(64) };
  await Promise.all([...Array.from({ length: 6 }, () => recordBookVerification(a, ['unrecognized', 'accepted'])), recordBookVerification(b, ['rejected', 'rejected'])]);
  const file = path.join(directory, 'diagnostics-v1.json'), saved = JSON.parse(await fs.readFile(file, 'utf8'));
  expect(saved.sources).toHaveLength(2); expect(saved.sources.find((r: typeof saved.sources[number]) => r.key === a.key)).toMatchObject({ runs: 6, outcomes: { accepted: 6, unrecognized: 6 }, last: { attempts: 2, submissions: 1 } });
  expect(saved.sources.find((r: typeof saved.sources[number]) => r.key === b.key)).toMatchObject({ runs: 1, outcomes: { rejected: 2 }, last: { outcome: 'rejected', submissions: 2 } });
  expect((await fs.stat(file)).mode & 0o777).toBe(0o600); expect(await fs.readdir(directory)).toEqual(['diagnostics-v1.json']);
});
it('bounds retained source keys and removes unrecognized fields from prior diagnostic data', async () => {
  const sources = Array.from({ length: 128 }, (_, i) => ({ key: i.toString(16).padStart(64, '0'), runs: 1, outcomes: { accepted: 1 }, last: {}, cookie: 'private-unrecognized-data' }));
  await fs.writeFile(path.join(directory, 'diagnostics-v1.json'), JSON.stringify({ version: 1, sources }));
  await recordBookVerification({ directory, key: 'f'.repeat(64) }, ['model-error']);
  const text = await fs.readFile(path.join(directory, 'diagnostics-v1.json'), 'utf8'), saved = JSON.parse(text);
  expect(saved.sources).toHaveLength(128); expect(saved.sources.some((r: typeof saved.sources[number]) => r.key === sources[0].key)).toBe(false); expect(text).not.toContain('private-unrecognized-data');
});
