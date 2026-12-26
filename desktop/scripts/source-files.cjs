const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootFiles = new Set([
  '.dockerignore', '.env.example', '.gitignore', 'Dockerfile', 'LICENSE', 'README.md',
  'docker-compose.yml', 'electron-builder.yml', 'eslint.config.mjs', 'next-env.d.ts',
  'next.config.ts', 'package-lock.json', 'package.json', 'postcss.config.mjs',
  'tailwind.config.ts', 'tsconfig.json', 'vitest.config.ts',
]);
const privateParts = new Set(['.secrets', '.git', '.desktop', '.design', '.next', 'dist', 'node_modules', 'test-results', 'playwright-report']);
const privateBookTools = new Set([
  'desktop/scripts/audit-book-sources.mjs', 'desktop/scripts/collect-book-sources.mjs',
  'desktop/scripts/probe-book-sources.mjs', 'desktop/scripts/verify-book-source-export.cjs',
  'desktop/scripts/export-auth-book-sources.mjs', 'desktop/scripts/book-auth-source-utils.cjs',
  'desktop/scripts/book-source-audit-utils.cjs', 'desktop/tests/book-auth-source-audit.test.cjs',
  'desktop/tests/book-source-audit.test.cjs',
]);
const secretPattern = /gh[opsur]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/]/;

function isSourceFile(name) {
  const parts = name.split('/');
  if (path.posix.isAbsolute(name) || name.includes('\\') || parts.some(p => !p || p === '.' || p === '..' || privateParts.has(p))) return false;
  if (parts.some(p => p === 'AGENTS.md' || /^\.env/.test(p) && p !== '.env.example' || /\.(?:log|pem|key|token|tsbuildinfo)$/.test(p))) return false;
  if (privateBookTools.has(name)) return false;
  if (['desktop/UPDATE-PLAN.zh-CN.md', 'desktop/RELEASE-RULES.zh-CN.md', 'desktop/source-audit.json', 'desktop/source-candidates.json', 'desktop/scripts/audit-sources.mjs'].includes(name) || name.startsWith('desktop/releases/')) return false;
  return rootFiles.has(name) || ['src', 'public', 'desktop'].includes(parts[0]) && parts.length > 1;
}

async function sourceFiles(root) {
  let names;
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (await fs.realpath(top) === await fs.realpath(root)) {
      const list = args => execFileSync('git', ['ls-files', ...args, '-z'], { cwd: root }).toString().split('\0').filter(Boolean);
      const deleted = new Set(list(['--deleted']));
      names = list(['--cached', '--others', '--exclude-standard']).filter(name => !deleted.has(name));
    }
  } catch { /* Downloaded source archives intentionally have no Git history. */ }
  if (!names) {
    names = [];
    async function visit(relative = '') {
      for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
        const name = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if ((relative || ['src', 'public', 'desktop'].includes(name)) && !privateParts.has(entry.name) && name !== 'desktop/releases') await visit(name);
        } else if (isSourceFile(name)) names.push(name);
      }
    }
    await visit();
  }
  const files = [...new Set(names.filter(isSourceFile))].sort();
  for (const required of ['LICENSE', 'package.json', 'package-lock.json', 'electron-builder.yml', 'desktop/main.cjs', 'desktop/update-helper.swift', 'desktop/update-trust.json', 'src/app/page.tsx']) {
    if (!files.includes(required)) throw new Error(`对应源码缺少必要文件：${required}`);
  }
  for (const file of files) {
    if (!(await fs.lstat(path.join(root, file))).isFile()) throw new Error(`源码不接受符号链接或特殊文件：${file}`);
    if (secretPattern.test(await fs.readFile(path.join(root, file), 'utf8'))) throw new Error('源码中发现疑似凭据，已停止归档（不输出凭据）');
  }
  return files;
}

async function writeSourceArchive(root, output) {
  const files = await sourceFiles(root);
  execFileSync('/usr/bin/tar', ['-czf', output, '--null', '-T', '-'], { cwd: root, input: Buffer.from(files.join('\0') + '\0'), env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return files;
}

function assertNoDefaultSources(root) {
  const file = path.join(root, 'desktop/default-sources.cjs');
  delete require.cache[require.resolve(file)];
  const sources = require(file);
  if (!Array.isArray(sources) || sources.length) throw new Error('发行 App 不得包含预设点播源');
}

module.exports = { isSourceFile, sourceFiles, writeSourceArchive, assertNoDefaultSources };
