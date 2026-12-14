const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const MAX_BYTES = 512 * 1024;
const OLD_APP = /^\.YYTV-previous-(\d+\.\d+\.\d+)-[a-f0-9]{8}\.app$/;
const keyAllowed = key => typeof key === 'string' && /^env_\d{1,3}$/.test(key);
const httpUrl = value => {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try { const u = new URL(value); return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password ? u.href.replace(/\/+$/, '') : undefined; } catch { return undefined; }
};

/** Read data from an old installed bundle without requiring/evaluating its JavaScript. */
function parseLegacySources(text) {
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('旧版源文件过大');
  const match = text.match(/module\.exports\s*=\s*(\[[\s\S]*\])\s*;?\s*$/);
  if (!match) return [];
  const rows = JSON.parse(match[1]);
  if (!Array.isArray(rows) || rows.length > 100) return [];
  return rows.flatMap((row, index) => {
    const url = httpUrl(row?.url);
    if (!url || typeof row.name !== 'string' || !row.name.trim() || row.name.length > 200) return [];
    return [{ key: `env_${index}`, name: row.name.trim(), url,
      ...(httpUrl(row.detail) ? { detail: httpUrl(row.detail) } : {}),
      isAdult: row.isAdult === true, ...(row.scope === 'anime' ? { scope: 'anime' } : {}),
      ...(typeof row.preferred === 'boolean' ? { preferred: row.preferred } : {}) }];
  });
}

async function readBounded(file) {
  const info = await fs.stat(file);
  if (!info.isFile() || info.size > MAX_BYTES) throw new Error('旧版源文件不可读取');
  const text = await fs.readFile(file, 'utf8');
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('旧版源文件过大');
  return text;
}

/** Only known siblings of this installation are considered; renderer requests never carry paths. */
async function recoverLegacySources({ appPath, userData, currentVersion, job }, keys) {
  if (!Array.isArray(keys) || keys.length > 100 || !keys.every(keyAllowed)) throw new Error('旧版源迁移请求无效');
  if (!keys.length) return { sources: [] };
  const requested = new Set(keys), parent = await fs.realpath(path.dirname(appPath));
  const cache = path.join(userData, 'Sources/legacy-presets.json');
  const candidates = [];
  const add = candidate => { if (typeof candidate === 'string' && path.dirname(candidate) === parent && !candidates.includes(candidate)) candidates.push(candidate); };
  if (/^[a-f0-9]{48}$/.test(job?.nonce)) add(path.join(parent, `.YYTV-update-${job.nonce}.app`));
  try {
    const result = JSON.parse(await readBounded(path.join(userData, 'Updates/result.json')));
    if (await fs.realpath(result.appPath) === await fs.realpath(appPath) && OLD_APP.test(path.basename(result.previousApp || ''))) add(result.previousApp);
  } catch { /* Manual installation or an interrupted earlier update may have no result. */ }
  try {
    const oldNames = (await fs.readdir(parent)).filter(name => OLD_APP.test(name)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const name of oldNames.slice(0, 12)) add(path.join(parent, name));
  } catch { /* The existing local snapshot can still be used. */ }
  let best = [];
  for (const candidate of candidates.slice(0, 14)) {
    try {
      const info = await fs.lstat(candidate);
      if (!info.isDirectory() || info.isSymbolicLink() || await fs.realpath(candidate) !== candidate) continue;
      const plist = path.join(candidate, 'Contents/Info.plist');
      const field = async key => (await promisify(execFile)('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { timeout: 3000, maxBuffer: 4096 })).stdout.trim();
      if (await field('CFBundleIdentifier') !== 'org.librespark.libretv.desktop') continue;
      const version = await field('CFBundleShortVersionString');
      if (!/^\d+\.\d+\.\d+$/.test(version) || version.localeCompare(currentVersion, undefined, { numeric: true }) >= 0) continue;
      const resources = path.join(candidate, 'Contents/Resources');
      if (await fs.realpath(resources) !== resources || (await fs.lstat(path.join(resources, 'app.asar'))).isSymbolicLink()) continue;
      // Electron's fs reads this data entry transparently from the ASAR; no old code is run.
      const sources = parseLegacySources(await readBounded(path.join(candidate, 'Contents/Resources/app.asar/default-sources.cjs')));
      if (!sources.some(source => requested.has(source.key))) continue;
      best = sources;
      try {
        await fs.mkdir(path.dirname(cache), { recursive: true, mode: 0o700 });
        const temporary = cache + '.tmp';
        await fs.writeFile(temporary, JSON.stringify({ version, sources }) + '\n', { mode: 0o600 });
        await fs.rename(temporary, cache);
      } catch { /* Renderer persistence still has to succeed before acknowledging the upgrade. */ }
      break;
    } catch { /* Missing/moved/damaged bundles never modify the user's settings. */ }
  }
  if (!best.length) {
    try {
      const saved = JSON.parse(await readBounded(cache));
      if (Array.isArray(saved.sources) && saved.sources.length <= 100) best = saved.sources.filter(source => keyAllowed(source?.key) && httpUrl(source?.url) && typeof source.name === 'string');
    } catch { /* No addresses can be inferred from source selection keys alone. */ }
  }
  return { sources: best.filter(source => requested.has(source.key)) };
}

module.exports = { recoverLegacySources, parseLegacySources };
