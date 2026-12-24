const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');

const REPOSITORY = 'yyxp1989/YYTV-Releases';
const APP_ID = 'org.librespark.libretv.desktop';
const MANIFEST_NAME = 'yytv-update.json';
const MAX_ZIP_BYTES = 1024 * 1024 * 1024;
const MAX_UPDATE_NOTES_LENGTH = 20000;

// Only known, user-facing update messages use this type.
class UpdateError extends Error {}

function parseVersion(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) throw new UpdateError('更新版本号无效');
  const parts = value.split('.').map(Number);
  if (parts.some(n => !Number.isSafeInteger(n))) throw new UpdateError('更新版本号无效');
  return parts;
}
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}
// Keep the signed notes as plain text so older clients can still display them.
function groupUpdateNotes(lines, target, installed) {
  const groups = new Map();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^v(\d+\.\d+\.\d+)(?:\s*\/\s*v\d+\.\d+\.\d+)?(?:\s*·\s*(.*))?$/.exec(line);
    const version = match?.[1] ?? target;
    try {
      if (compareVersions(version, target) > 0 || (installed && compareVersions(version, installed) <= 0)) continue;
    } catch { continue; }
    if (!groups.has(version)) groups.set(version, new Map());
    const text = match ? match[2] : line;
    if (text) groups.get(version).set(text, line);
  }
  return [...groups.keys()].sort((a, b) => compareVersions(b, a))
    .map(version => ({ version, entries: groups.get(version) }));
}

function visibleUpdateNotes(notes, target, installed, dates = {}) {
  const seen = new Set();
  const result = [];
  for (const { version, entries } of groupUpdateNotes(notes.split(/\r?\n/), target, installed)) {
    const lines = [];
    for (const text of entries.keys()) {
      const key = text.normalize('NFKC').replace(/\s+/g, '').replace(/[。.!！]+$/, '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      lines.push(text);
    }
    if (!lines.length) continue;
    const date = dates?.[version];
    const dated = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date));
    result.push({ version, lines, ...(dated ? { date } : {}) });
  }
  return result;
}

function releaseUrl(version, filename) {
  parseVersion(version);
  return `https://github.com/${REPOSITORY}/releases/download/v${version}/${filename}`;
}
function verifySignedPayload(envelope, trust) {
  if (!envelope || envelope.schemaVersion !== 1 || envelope.keyId !== trust.keyId || typeof envelope.payload !== 'string' || envelope.payload.length > 128 * 1024 || typeof envelope.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature)) throw new UpdateError('更新清单格式或签名无效');
  const bytes = Buffer.from(envelope.payload, 'base64');
  if (bytes.toString('base64') !== envelope.payload || !crypto.verify(null, bytes, trust.publicKey, Buffer.from(envelope.signature, 'base64'))) throw new UpdateError('更新清单签名校验失败');
  return JSON.parse(bytes.toString('utf8'));
}
function verifyManifest(envelope, trust, version, currentVersion) {
  const data = verifySignedPayload(envelope, trust);
  parseVersion(data.version);
  if (data.version !== version || compareVersions(data.version, currentVersion) <= 0 || data.appId !== APP_ID || data.platform !== 'darwin' || data.arch !== 'arm64' || data.protocol !== 1 || data.minOS !== '13.0') throw new UpdateError('更新包与本机应用或版本不匹配');
  const filename = `YYTV-${version}-apple-silicon.zip`;
  if (data.url !== releaseUrl(version, filename) || data.filename !== filename || !/^[a-f0-9]{64}$/.test(data.sha256) || !Number.isSafeInteger(data.size) || data.size < 1024 || data.size > MAX_ZIP_BYTES || typeof data.notes !== 'string' || data.notes.length > MAX_UPDATE_NOTES_LENGTH || !Number.isFinite(Date.parse(data.publishedAt))) throw new UpdateError('更新包地址或校验信息无效');
  return data;
}

/** Inspect central directory and symlink payloads before macOS ditto sees any archive entry. */
async function inspectZip(filename, root = 'YYTV.app', { appleMetadata = false } = {}) {
  const file = await fs.open(filename, 'r');
  try {
    const { size } = await file.stat();
    const tail = Buffer.alloc(Math.min(size, 65557));
    await file.read(tail, 0, tail.length, size - tail.length);
    let end = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) { end = i; break; }
    if (end < 0 || tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6)) throw new UpdateError('不支持的更新压缩包');
    const count = tail.readUInt16LE(end + 10), length = tail.readUInt32LE(end + 12), start = tail.readUInt32LE(end + 16);
    if (!count || count >= 65535 || length > 16 * 1024 * 1024 || start + length > size - 22) throw new UpdateError('更新压缩包目录无效');
    const central = Buffer.alloc(length); await file.read(central, 0, length, start);
    const entries = [], seen = new Set(); let offset = 0, expanded = 0;
    for (let i = 0; i < count; i++) {
      if (offset + 46 > central.length || central.readUInt32LE(offset) !== 0x02014b50) throw new UpdateError('更新压缩包目录损坏');
      const flags = central.readUInt16LE(offset + 8), method = central.readUInt16LE(offset + 10), packed = central.readUInt32LE(offset + 20), unpacked = central.readUInt32LE(offset + 24), n = central.readUInt16LE(offset + 28), extra = central.readUInt16LE(offset + 30), comment = central.readUInt16LE(offset + 32);
      if (offset + 46 + n + extra + comment > central.length) throw new UpdateError('更新压缩包目录损坏');
      const name = central.subarray(offset + 46, offset + 46 + n).toString('utf8');
      const normal = name.endsWith('/') ? name.slice(0, -1) : name;
      const metadata = appleMetadata && (name === '__MACOSX/' || name.startsWith('__MACOSX/' + root + '/'));
      const symlink = (central.readUInt32LE(offset + 38) >>> 16 & 0xf000) === 0xa000;
      if ((!name.startsWith(root + '/') && !metadata) || (metadata && symlink) || /[\x00-\x1f\\]/.test(name) || normal.split('/').some(v => !v || v === '.' || v === '..') || seen.has(normal) || flags & 1 || ![0, 8].includes(method)) throw new UpdateError('更新压缩包包含不安全路径');
      seen.add(normal); expanded += unpacked;
      if (expanded > 3 * 1024 ** 3) throw new UpdateError('更新压缩包展开后过大');
      entries.push({ name: normal, symlink, packed, unpacked, method, local: central.readUInt32LE(offset + 42) });
      offset += 46 + n + extra + comment;
    }
    if (offset !== central.length) throw new UpdateError('更新压缩包目录不完整');
    const links = new Set(entries.filter(e => e.symlink).map(e => e.name));
    for (const entry of entries) {
      let parent = path.posix.dirname(entry.name);
      while (parent !== '.') { if (links.has(parent)) throw new UpdateError('更新压缩包通过链接写入文件'); parent = path.posix.dirname(parent); }
      if (!entry.symlink) continue;
      if (entry.packed > 4096 || entry.unpacked > 4096) throw new UpdateError('更新压缩包链接无效');
      const header = Buffer.alloc(30); await file.read(header, 0, 30, entry.local);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new UpdateError('更新压缩包链接损坏');
      const body = Buffer.alloc(entry.packed);
      await file.read(body, 0, body.length, entry.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28));
      const target = (entry.method === 8 ? zlib.inflateRawSync(body, { maxOutputLength: 4096 }) : body).toString('utf8');
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(entry.name), target));
      if (!target || path.posix.isAbsolute(target) || /[\x00-\x1f\\]/.test(target) || target.split('/').includes('..') || !resolved.startsWith(root + '/')) throw new UpdateError('更新压缩包链接越界');
    }
    return { expanded, count };
  } finally { await file.close(); }
}

module.exports = { UpdateError, REPOSITORY, APP_ID, MANIFEST_NAME, MAX_ZIP_BYTES, MAX_UPDATE_NOTES_LENGTH, parseVersion, compareVersions, groupUpdateNotes, visibleUpdateNotes, releaseUrl, verifyManifest, inspectZip };
