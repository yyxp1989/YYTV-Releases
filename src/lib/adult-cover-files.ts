import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const MAGIC = Buffer.from('YYTV-COVER\x01');
const MAX_RECORD_BYTES = 128 * 1024;
const MAX_STORAGE_BYTES = 512 * 1024 * 1024;
const MAX_AGE = 30 * 86_400_000;
const SWEEP_INTERVAL = 10 * 60_000;
export const ADULT_COVER_DELETE_BATCH = 4096;
export const ADULT_COVER_ID = /^[a-f0-9]{64}$/;
const COVER_FILE = /^[a-f0-9]{64}\.yytvcover$/;
const COVER_TEMPORARY = /^[a-f0-9]{64}\.yytvcover\.[a-f0-9-]+\.tmp$/;

type Cover = { bytes: Uint8Array; contentType: string };
const pending = new Map<string, Promise<Cover | undefined>>();
const nextSweep = new Map<string, number>();
const clearing = new Map<string, Promise<void>>();

async function compactCoverFiles(directory: string) {
  const names = await readdir(directory);
  const expires = Date.now() - MAX_AGE;
  let bytes = 0;
  const records: { file: string; size: number; modified: number }[] = [];
  for (const name of names) {
    if (!COVER_FILE.test(name) && !COVER_TEMPORARY.test(name)) continue;
    const file = path.join(directory, name);
    const stat = await lstat(file).catch(() => undefined);
    if (!stat?.isFile()) continue;
    if (stat.mtimeMs < expires || name.endsWith('.tmp') && stat.mtimeMs < Date.now() - SWEEP_INTERVAL) {
      await rm(file, { force: true });
    } else if (!name.endsWith('.tmp')) {
      bytes += stat.size;
      records.push({ file, size: stat.size, modified: stat.mtimeMs });
    }
  }
  if (bytes <= MAX_STORAGE_BYTES) return;
  records.sort((a, b) => a.modified - b.modified);
  for (const { file, size } of records) {
    await rm(file, { force: true });
    bytes -= size;
    if (bytes <= MAX_STORAGE_BYTES) break;
  }
}

async function loadCover(directory: string, key: string, fetchCover: () => Promise<Cover | undefined>) {
  const file = path.join(directory, key);
  const cached = await lstat(file).then(stat => stat.isFile() && stat.size <= MAX_RECORD_BYTES && stat.mtimeMs > Date.now() - MAX_AGE
    ? readFile(file) : undefined).catch(() => undefined);
  if (cached?.subarray(0, MAGIC.length).equals(MAGIC) &&
      cached.toString('ascii', MAGIC.length + 8, MAGIC.length + 12) === 'WEBP') {
    return { bytes: cached.subarray(MAGIC.length), contentType: 'image/webp' };
  }
  const original = await fetchCover();
  if (!original) return;
  const bytes = await sharp(original.bytes, { limitInputPixels: 24_000_000 })
    .autoOrient().resize({ width: 288, height: 512, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 }).toBuffer();
  const record = Buffer.concat([MAGIC, bytes]);
  if (record.length <= MAX_RECORD_BYTES) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (Date.now() >= (nextSweep.get(directory) ?? 0)) {
        nextSweep.set(directory, Date.now() + SWEEP_INTERVAL);
        void compactCoverFiles(directory).catch(() => {});
      }
      await writeFile(temporary, record, { mode: 0o600, flag: 'wx' });
      await rename(temporary, file);
    } catch {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
  return { bytes, contentType: 'image/webp' };
}

export function readAdultCoverFile(directory: string, url: string, fetchCover: () => Promise<Cover | undefined>) {
  if (clearing.has(directory)) return Promise.resolve(undefined);
  const key = createHash('sha256').update(url).digest('hex') + '.yytvcover';
  const file = path.join(directory, key);
  const existing = pending.get(file);
  if (existing) return existing;
  const task = loadCover(directory, key, fetchCover).finally(() => pending.delete(file));
  pending.set(file, task);
  return task;
}

function coverEntries(directory: string) {
  return readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
}

export async function clearAdultCoverFiles(directory: string, ids: readonly string[]) {
  const selected = new Set(ids);
  const previous = clearing.get(directory);
  const clear = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
    const writes = [...pending].filter(([file]) => path.dirname(file) === directory && selected.has(path.basename(file).slice(0, 64)));
    await Promise.allSettled(writes.map(([, work]) => work));
    const names = await coverEntries(directory);
    const files = names.filter(entry => entry.isFile() && selected.has(entry.name.slice(0, 64)) &&
      (COVER_FILE.test(entry.name) || COVER_TEMPORARY.test(entry.name)));
    for (let start = 0; start < files.length; start += 64) {
      await Promise.all(files.slice(start, start + 64).map(({ name }) => rm(path.join(directory, name), { force: true })));
    }
  });
  clearing.set(directory, clear);
  try { await clear; }
  finally { if (clearing.get(directory) === clear) clearing.delete(directory); }
}

export async function adultCoverInventory(directory: string, signal: AbortSignal) {
  const names = await coverEntries(directory);
  const covers = names.filter(entry => entry.isFile() && COVER_FILE.test(entry.name));
  const files: { id: string; bytes: number }[] = [];
  for (let start = 0; start < covers.length; start += 64) {
    signal.throwIfAborted();
    const rows = await Promise.all(covers.slice(start, start + 64).map(async ({ name }) => {
      const stat = await lstat(path.join(directory, name)).catch(error => {
        if (error.code === 'ENOENT') return;
        throw error;
      });
      if (stat?.isFile()) return { id: name.slice(0, 64), bytes: stat.size };
    }));
    files.push(...rows.filter(row => row !== undefined));
  }
  return files;
}
