// Build-stage pruning only. Never call against userData, Runtime or an installed App.
const fs = require('node:fs/promises');
const path = require('node:path');
const excluded = [
  'node_modules/typescript',
  'node_modules/next/dist/compiled/amphtml-validator',
  'node_modules/next/dist/compiled/next-devtools',
  'node_modules/next/dist/server/capsize-font-metrics.json',
  'public/icons/yytv-icon.png',
  'node_modules/onnxruntime-node/lib', 'node_modules/onnxruntime-node/script',
  'node_modules/onnxruntime-common/lib',
];
async function pruneServer(folder) {
  const root = await fs.realpath(folder);
  const report = { files: 0, bytes: 0 };
  async function visit(relative = '') {
    const file = path.join(root, relative), stat = await fs.lstat(file);
    if (stat.isSymbolicLink()) throw Error('Server staging must not contain symbolic links');
    const parts = relative.split('/'), onnx = /^node_modules\/onnxruntime-(node|common)\//.test(relative);
    const omit = parts.some(part => part.startsWith('._')) || excluded.some(p => relative === p || relative.startsWith(p + '/'))
      || onnx && (/\.(?:map|d\.ts)$/.test(relative) || path.basename(relative) === 'README.md');
    if (stat.isDirectory()) {
      for (const name of await fs.readdir(file)) await visit(relative ? relative + '/' + name : name);
      if (omit) await fs.rmdir(file);
    } else if (omit) { await fs.unlink(file); report.files++; report.bytes += stat.size; }
  }
  await visit(); return report;
}
module.exports = { pruneServer };
