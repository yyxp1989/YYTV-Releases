const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { execFile } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const tar = require('tar');
const sourcePolicy = require('./source-files.cjs');
const { APP_ID, MANIFEST_NAME, MAX_UPDATE_NOTES_LENGTH, inspectZip, parseVersion, groupUpdateNotes, releaseUrl, verifyManifest } = require('../update-manifest.cjs');
const run = promisify(execFile);

const vagueUpdateNotes = new Set(['UI优化', '播放源优化', '短剧模块优化', '短剧']);
const updateHistoryFile = 'docs/internal/UPDATE-CHANGELOG.md';

function requireUpdateNote(value) {
  const note = value.trim().normalize('NFC');
  if (!note || [...note].length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new Error('每条更新日志须为一行，最多 80 个字符');
  }
  if (vagueUpdateNotes.has(note)) throw new Error('请写清用户能看到或使用的具体变化');
  if (/hghub|红果短剧|https?:\/\/|www\./i.test(note)) throw new Error('更新日志请省略内部模块名称和链接');
  return note;
}

function updateNoteLines(values = []) {
  return [...new Set(values.map(requireUpdateNote))];
}

async function readUpdateHistory(root, version) {
  const history = await fs.readFile(path.join(root, updateHistoryFile), 'utf8');
  const lines = history.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const label = `v${version}`;
  if (lines.at(-1) !== label && !lines.at(-1)?.startsWith(label + ' · ')) {
    throw new Error(`请在 ${updateHistoryFile} 末尾追加 ${label} 的更新日志`);
  }

  return releaseNotes(lines, version);
}

function releaseNotes(lines, version) {
  const notes = [];
  let length = 0;
  for (const group of groupUpdateNotes(lines, version)) {
    const entries = group.entries.size ? [...group.entries.values()] : [`v${group.version}`];
    const size = entries.join('\n').length + (notes.length ? 1 : 0);
    if (length + size > MAX_UPDATE_NOTES_LENGTH) {
      if (!notes.length) throw new Error('本次更新日志超过客户端清单容量');
      break;
    }
    notes.push(...updateNoteLines(entries));
    length += size;
  }
  return notes;
}

function parseReleaseOptions(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (['--prepared', '--draft', '--prepare-only', '--zip-only', '--dmg'].includes(flag)) options[flag.slice(2)] = true;
    else if (['--notes', '--version', '--update-note', '--source-url'].includes(flag)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`${flag} 缺少参数`);
      if (flag === '--update-note') (options.updateNotes ??= []).push(value);
      else options[flag.slice(2)] = value;
    } else throw new Error(`未知发行参数：${flag}`);
  }
  if (options.dmg && options['zip-only']) throw new Error('--dmg 与 --zip-only 不能同时使用');
  if (!options.notes) throw new Error('请提供 --notes <更新说明.md>；发行仅使用已有成品，不运行测试或构建');
  if (options['source-url']) {
    const url = URL.parse(options['source-url']);
    if (url?.protocol !== 'https:' || url.username || url.password) {
      throw new Error('--source-url 必须是可匿名访问的 HTTPS 源码地址');
    }
    options['source-url'] = url.href;
  }
  if (options.updateNotes) options.updateNotes = updateNoteLines(options.updateNotes);
  return options;
}

// Publication must never change the source version after App acceptance.
async function readReleaseVersion(root, requested) {
  const read = async file => JSON.parse(await fs.readFile(path.join(root, file), 'utf8'));
  const [pkg, lock, desktop] = await Promise.all(['package.json', 'package-lock.json', 'desktop/package.json'].map(read));
  parseVersion(pkg.version);
  if (requested !== undefined) parseVersion(requested);
  if ([lock.version, lock.packages?.['']?.version, desktop.version, requested ?? pkg.version].some(value => value !== pkg.version)) {
    throw new Error('发行版本不一致；请在构建验收前统一 package.json、package-lock.json 和 desktop/package.json，发行不会改版本或重建 App');
  }
  return pkg.version;
}

async function hashFile(file) {
  if (!(await fs.lstat(file)).isFile()) throw new Error('发行文件必须是普通文件');
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) { hash.update(chunk); size += chunk.length; }
  return { sha256: hash.digest('hex'), size };
}

async function verifyReleaseZip(archive, bundle) {
  await inspectZip(archive);
  for (const file of ['Contents/Info.plist', 'Contents/MacOS/YYTV', 'Contents/_CodeSignature/CodeResources', 'Contents/Resources/app.asar']) {
    const local = await fs.readFile(path.join(bundle, file));
    const { stdout } = await run('/usr/bin/unzip', ['-p', archive, `YYTV.app/${file}`], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 });
    if (!local.equals(stdout)) throw new Error(`ZIP 与已验收 App 不一致：${file}`);
  }
}

// Traverse the archive once. No archive path is ever extracted to disk.
async function verifySourceArchive(root, archive, files) {
  if (new Set(files).size !== files.length || files.some(file => !sourcePolicy.isSourceFile(file))) throw new Error('源码清单范围无效');
  const expected = new Map();
  for (const file of files) expected.set(file, await hashFile(path.join(root, file)));
  const seen = new Set();
  let failure;
  const parser = new tar.Parser({
    strict: true,
    onReadEntry(entry) {
      const file = entry.path, local = expected.get(file);
      if (!local || !sourcePolicy.isSourceFile(file) || seen.has(file) || entry.type !== 'File' || entry.size !== local.size) {
        failure ??= new Error('源码归档范围、类型或大小与当前源码不一致');
        entry.resume();
        return;
      }
      seen.add(file);
      const hash = crypto.createHash('sha256');
      let size = 0;
      entry.on('data', chunk => { hash.update(chunk); size += chunk.length; });
      entry.on('end', () => {
        if (size !== local.size || hash.digest('hex') !== local.sha256) failure ??= new Error(`源码归档不是当前版本：${file}`);
      });
      entry.resume();
    },
  });
  parser.on('ignoredEntry', () => { failure ??= new Error('源码归档含不支持的文件类型或元数据'); });
  await new Promise((resolve, reject) => {
    const stream = createReadStream(archive);
    parser.on('error', error => { stream.destroy(); reject(error); });
    stream.on('error', error => parser.abort(error));
    parser.once('end', resolve);
    stream.pipe(parser);
  });
  if (failure) throw failure;
  if (seen.size !== expected.size) throw new Error('源码归档缺少当前源码文件');
  return seen.size;
}

function releaseDate(timestamp) {
  return new Date(timestamp).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

async function prepareUpdateManifest(root, version, zip, privateKey, trust, updateNotes = []) {
  const notes = releaseNotes(updateNotes, version).join('\n') || `v${version}`;
  if (notes.length > MAX_UPDATE_NOTES_LENGTH) throw new Error('更新日志超过客户端清单容量');
  const filename = `YYTV-${version}-apple-silicon.zip`;
  const expected = { version, appId: APP_ID, platform: 'darwin', arch: 'arm64', protocol: 1, minOS: '13.0', filename, url: releaseUrl(version, filename), sha256: zip.sha256, size: zip.size };
  const parts = parseVersion(version);
  const previous = parts[2] ? `${parts[0]}.${parts[1]}.${parts[2] - 1}` : parts[1] ? `${parts[0]}.${parts[1] - 1}.0` : `${Math.max(0, parts[0] - 1)}.0.0`;
  const file = path.join(root, 'dist', MANIFEST_NAME);
  const datesFile = path.join(root, 'docs/internal/UPDATE-DATES.json');
  const dates = await fs.readFile(datesFile, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return {};
  });
  const noteDates = {};
  for (const group of groupUpdateNotes(notes.split('\n'), version)) {
    const date = dates[group.version];
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) noteDates[group.version] = date;
  }
  let publishedAt;
  try {
    const envelope = JSON.parse(await fs.readFile(file, 'utf8'));
    const data = verifyManifest(envelope, trust, version, previous);
    if (Object.entries(expected).every(([key, value]) => data[key] === value)) {
      noteDates[version] ??= releaseDate(data.publishedAt);
      if (data.notes === notes && JSON.stringify(data.noteDates) === JSON.stringify(noteDates)) return { reused: true };
      publishedAt = data.publishedAt;
    }
  } catch (error) {
    if (error.code && error.code !== 'ENOENT') throw error;
    // Missing, stale or invalid local manifests are recreated with the trusted key.
  }
  publishedAt ??= new Date().toISOString();
  noteDates[version] ??= releaseDate(publishedAt);
  const data = { ...expected, notes, publishedAt, noteDates };
  const bytes = Buffer.from(JSON.stringify(data));
  const envelope = { schemaVersion: 1, keyId: trust.keyId, payload: bytes.toString('base64'), signature: crypto.sign(null, bytes, privateKey).toString('base64') };
  verifyManifest(envelope, trust, version, previous);
  await fs.writeFile(file, JSON.stringify(envelope, null, 2) + '\n');
  return { reused: false };
}

module.exports = { releaseDate, parseReleaseOptions, readUpdateHistory, readReleaseVersion, hashFile, verifyReleaseZip, verifySourceArchive, prepareUpdateManifest };
