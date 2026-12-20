import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sign, verify } from 'node:crypto';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2), option = (key, fallback) => args.includes(key) ? args[args.indexOf(key) + 1] : fallback;
// Compile our local validator, never any remotely supplied code.
const local = await fs.readFile(path.join(root, 'src/lib/ad-rule-policy.ts'), 'utf8');
const compiled = ts.transpileModule(local, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const { validateAdRules, AD_RULE_PURPOSE, AD_RULE_MAX_BYTES } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const trust = JSON.parse(await fs.readFile(path.join(root, 'desktop/update-trust.json'), 'utf8'));
const input = path.resolve(root, option('--input', 'src/lib/ad-filter-rules.json'));
const output = path.resolve(root, option('--output', '.desktop/ad-rules/yytv-ad-rules.json'));
const rules = validateAdRules(JSON.parse(await fs.readFile(input, 'utf8')));
const payload = Buffer.from(JSON.stringify(rules)).toString('base64');
const bytes = Buffer.from(`${AD_RULE_PURPOSE}\n${payload}`);
const privateKey = await fs.readFile(path.join(root, '.secrets/update-signing-private.pem'));
const signature = sign(null, bytes, privateKey).toString('base64');
if (!verify(null, bytes, trust.publicKey, Buffer.from(signature, 'base64'))) throw new Error('签名私钥与客户端公钥不匹配');
const envelope = JSON.stringify({ purpose: AD_RULE_PURPOSE, keyId: trust.keyId, payload, signature }) + '\n';
if (Buffer.byteLength(envelope) > AD_RULE_MAX_BYTES) throw new Error('规则文件过大');
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(output, envelope, { mode: 0o600 });
console.log(`已准备签名规则 v${rules.version}：${path.relative(root, output)}`);

if (args.includes('--publish')) {
  const token = (await fs.readFile(path.join(root, '.secrets/github-development.token'), 'utf8')).trim();
  const endpoint = 'https://api.github.com/repos/yyxp1989/YYTV-Releases/contents/yytv-ad-rules.json';
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' };
  const previous = await fetch(endpoint, { headers, signal: AbortSignal.timeout(15000), redirect: 'error' });
  let sha;
  if (previous.ok) {
    const remote = await previous.json(); sha = remote.sha;
    const old = JSON.parse(Buffer.from(remote.content, 'base64').toString('utf8'));
    if (old.purpose !== AD_RULE_PURPOSE || !verify(null, Buffer.from(`${AD_RULE_PURPOSE}\n${old.payload}`), trust.publicKey, Buffer.from(old.signature, 'base64'))) throw new Error('远端规则签名无效，停止覆盖');
    const current = validateAdRules(JSON.parse(Buffer.from(old.payload, 'base64').toString('utf8')));
    if (rules.version <= current.version) throw new Error('规则版本必须递增');
  } else if (previous.status !== 404) throw new Error(`读取远端规则失败：${previous.status}`);
  const response = await fetch(endpoint, { method: 'PUT', headers, redirect: 'error', signal: AbortSignal.timeout(15000), body: JSON.stringify({ message: `rules v${rules.version}`, content: Buffer.from(envelope).toString('base64'), ...(sha ? { sha } : {}) }) });
  if (!response.ok) throw new Error(`发布规则失败：${response.status}`);
  console.log(`已发布规则 v${rules.version}`);
}
