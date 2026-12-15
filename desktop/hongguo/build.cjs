const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const asar = require('@electron/asar');
const { adaptOfficialZip } = require('./adapter.cjs');

const upstream = {
  version: '7.9.0',
  revision: '11223b03313bca2b9ea54a9f2d059afb12889770',
  asset: 'https://github.com/jackotom/hongguo-drama/releases/download/v7.9/hongguo-downloader-7.9-mac-arm64.zip',
  sha256: '7443ed3f14678c44609ff2a72ba1d9b0fea91cd79029b386bdf9a325c1af42c2',
};

async function exists(target) {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

async function build(output, input) {
  await fs.mkdir(path.dirname(output), { recursive: true });
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-hongguo-build-'));
  try {
    let zip = input;
    if (!zip) {
      zip = path.join(work, 'upstream.zip');
      execFileSync('/usr/bin/curl', ['-fLsS', '--retry', '2', '--max-time', '360', '-o', zip, upstream.asset], { stdio: 'inherit' });
    }
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(zip)) hash.update(bytes);
    if (hash.digest('hex') !== upstream.sha256) throw new Error('红果官方 ZIP 校验失败');
    const staging = await fs.mkdtemp(path.join(path.dirname(output), '.hongguo-'));
    let previous = null;
    try {
      await adaptOfficialZip(zip, staging, upstream, { extractRuntime: asar.extractAll });
      // A directory rename cannot replace a non-empty directory, so the current module is
      // kept aside until the new build is in place and restored if the swap fails.
      if (await exists(output)) {
        previous = path.join(path.dirname(output), `.hongguo-previous-${process.pid}-${Date.now()}`);
        await fs.rename(output, previous);
      }
      await fs.rename(staging, output);
      const replaced = previous;
      previous = null;
      if (replaced) await fs.rm(replaced, { recursive: true, force: true });
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
      if (previous) {
        await fs.rm(output, { recursive: true, force: true }).catch(() => {});
        await fs.rename(previous, output).catch(() => {});
      }
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

if (require.main === module) {
  build(path.resolve(process.argv[2] || '.desktop/hongguo'), process.argv[3]).catch(error => {
    for (let current = error; current; current = current.cause) console.error(current.message);
    process.exitCode = 1;
  });
}
module.exports = { upstream, build };
