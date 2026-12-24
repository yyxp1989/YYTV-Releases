import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import sourcePolicy from './source-files.cjs';
import releaseAssets from './release-assets.cjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'); process.chdir(root);
const require = createRequire(import.meta.url);
const { REPOSITORY, MANIFEST_NAME, releaseUrl } = require('../update-manifest.cjs');
const { validateBundle } = require('../updater.cjs');
const options = releaseAssets.parseReleaseOptions(process.argv.slice(2));
const version = await releaseAssets.readReleaseVersion(root, options.version);
const sourceUrl = options['source-url'];
if (!sourceUrl) throw new Error('请提供 --source-url <对应源码的公开地址>');
const directAsset = new URL(releaseUrl(version, `YYTV-${version}-source.tar.gz`));
const source = new URL(sourceUrl);
if (source.origin === directAsset.origin && source.pathname === directAsset.pathname) {
  throw new Error('--source-url 请使用独立托管的本版对应源码地址');
}
const privateNotes = (await fs.readFile(options.notes, 'utf8')).trim();
if (!privateNotes || privateNotes.length > 16000) throw new Error('更新说明为空或过长');
const releaseTitle = `v${version}`;
const updateNotes = options.updateNotes ?? await releaseAssets.readUpdateHistory(root, version);
// --prepared remains accepted for old commands; publication always reuses artifacts.
sourcePolicy.assertNoDefaultSources(root);
const bundle = path.resolve('dist/mac-arm64/YYTV.app');
await validateBundle(bundle, version);
const zipName = `YYTV-${version}-apple-silicon.zip`;
const dmgName = `YYTV-${version}-apple-silicon.dmg`;
const guide = `YYTV-${version}-source.md`;
const files = [zipName, guide];
if (options.dmg) files.unshift(dmgName);
for (const file of files) if (file !== guide) await fs.access(path.join('dist', file));
await releaseAssets.verifyReleaseZip(path.resolve('dist', zipName), bundle);
await fs.writeFile(path.join('dist', guide), `# YYTV ${releaseTitle} 对应源码\n\n本版 YYTV 和随附组件的对应源码可免费下载。\n\n<${sourceUrl}>\n`);
const trust = JSON.parse(await fs.readFile('desktop/update-trust.json', 'utf8'));
let privateKey;
try { privateKey = crypto.createPrivateKey(await fs.readFile('.secrets/update-signing-private.pem')); }
catch { throw new Error('缺少本地更新签名私钥，请从维护者备份恢复 .secrets/update-signing-private.pem，不要重建替换已发布公钥'); }
if (crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }) !== trust.publicKey) throw new Error('发布私钥与客户端固定公钥不匹配');
const artifacts = new Map();
for (const file of files) {
  const location = path.join('dist', file);
  artifacts.set(file, { location, ...await releaseAssets.hashFile(location) });
}
await releaseAssets.prepareUpdateManifest(root, version, artifacts.get(zipName), privateKey, trust, updateNotes);
const manifest = path.join('dist', MANIFEST_NAME);
artifacts.set(MANIFEST_NAME, { location: manifest, ...await releaseAssets.hashFile(manifest) });
const stage = path.join('.desktop', 'releases', version); await fs.mkdir(stage, { recursive: true });
const sumsName = 'SHA256SUMS.txt';
const sums = path.join(stage, sumsName);
const checksums = [...artifacts].map(([file, info]) => `${info.sha256}  ${file}\n`).join('');
await fs.writeFile(sums, checksums);
await fs.writeFile(path.join('dist', sumsName), checksums);
artifacts.set(sumsName, { location: sums, size: Buffer.byteLength(checksums), sha256: crypto.createHash('sha256').update(checksums).digest('hex') });
await fs.writeFile(path.join(stage, 'private-release-notes.md'), privateNotes + '\n');
const bodyFile = path.join(stage, 'release-notes.md'); await fs.writeFile(bodyFile, releaseTitle + '\n');
console.log(`Verified release ZIP against the existing App; signed update manifest for ${version}.`);
if (options['prepare-only']) { console.log('Prepared release assets without contacting GitHub.'); process.exit(0); }
const env = { ...process.env };
if (!env.GH_TOKEN && !env.GITHUB_TOKEN) { try { env.GH_TOKEN = (await fs.readFile('.secrets/github-development.token', 'utf8')).trim(); } catch { /* gh may use its existing OS keychain. */ } }
const gh = (args, input) => execFileSync('gh', args, { env, input, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
const repo = JSON.parse(gh(['api', `repos/${REPOSITORY}`]));
if (repo.private || repo.full_name.toLowerCase() !== REPOSITORY.toLowerCase()) throw new Error('发行仓库必须是指定的公开仓库');
const endpoint = `repos/${REPOSITORY}/releases`;
const releaseArgs = [releaseTitle, '--repo', REPOSITORY];
const releases = JSON.parse(gh(['api', '--paginate', '--slurp', `${endpoint}?per_page=100`])).flat();
let draft = releases.find(release => release.tag_name === releaseTitle);
if (!draft) {
  draft = JSON.parse(gh(['api', '--method', 'POST', endpoint, '--input', '-'], JSON.stringify({
    tag_name: releaseTitle, target_commitish: 'main', name: releaseTitle, body: releaseTitle, draft: true,
  })));
}
if (!draft.draft) throw new Error('此版本已公开，禁止覆盖。请递增版本号');
const matches = (asset, info) => asset?.state === 'uploaded' && asset.size === info.size && asset.digest === `sha256:${info.sha256}`;
const existing = new Map(draft.assets.map(asset => [asset.name, asset]));
let changed = false;
if (!options.dmg && existing.has(dmgName)) {
  gh(['release', 'delete-asset', releaseTitle, dmgName, '--repo', REPOSITORY, '--yes']);
  existing.delete(dmgName);
  changed = true;
}
for (const name of existing.keys()) {
  if (!artifacts.has(name)) throw new Error(`草稿含意外附件：${name}`);
}
if (draft.name !== releaseTitle || draft.body?.trim() !== releaseTitle) {
  gh(['release', 'edit', ...releaseArgs, '--title', releaseTitle, '--notes-file', bodyFile]);
  changed = true;
}
for (const [file, info] of artifacts) {
  const asset = existing.get(file);
  if (!matches(asset, info)) {
    console.log(`Uploading ${file}`);
    gh(['release', 'upload', ...releaseArgs, info.location, ...(asset ? ['--clobber'] : [])]);
    changed = true;
  }
}
if (changed) draft = JSON.parse(gh(['api', `${endpoint}/${draft.id}`]));
if (!draft.draft || draft.tag_name !== releaseTitle || draft.name !== releaseTitle ||
    draft.body?.trim() !== releaseTitle || draft.assets.length !== artifacts.size) throw new Error('发行草稿文案或附件数量不正确');
const verified = new Set();
for (const asset of draft.assets) {
  if (verified.has(asset.name) || !artifacts.has(asset.name) || !matches(asset, artifacts.get(asset.name))) {
    throw new Error(`远端附件校验失败：${asset.name}`);
  }
  verified.add(asset.name);
}
if (options.draft) { console.log(`Draft verified: https://github.com/${REPOSITORY}/releases`); process.exit(0); }
gh(['release', 'edit', ...releaseArgs, '--draft=false', '--latest']);
console.log(`Published https://github.com/${REPOSITORY}/releases/tag/v${version}`);

const datesFile = path.join(root, 'docs/internal/UPDATE-DATES.json');
const dates = await fs.readFile(datesFile, 'utf8').then(JSON.parse).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return {};
});
for (const release of releases) {
  if (!release.draft && !release.prerelease && /^v\d+\.\d+\.\d+$/.test(release.tag_name) && release.published_at) {
    dates[release.tag_name.slice(1)] = releaseAssets.releaseDate(release.published_at);
  }
}
dates[version] = releaseAssets.releaseDate(Date.now());
await fs.mkdir(path.dirname(datesFile), { recursive: true });
await fs.writeFile(datesFile + '.tmp', JSON.stringify(dates, null, 2) + '\n');
await fs.rename(datesFile + '.tmp', datesFile);
