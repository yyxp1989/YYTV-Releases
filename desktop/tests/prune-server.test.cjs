const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { pruneServer } = require('../scripts/prune-server.cjs');
async function fixture(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-build-pruning-')); t.after(() => fs.rm(root, { recursive: true, force: true })); const write = async name => { const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, 'fixture'); }; return { root, write, exists: name => fs.access(path.join(root, name)).then(() => true, () => false) }; }
test('pruning removes explicit build artifacts while keeping native libraries, both JS module formats, models, public icons and licenses', async t => {
  const f = await fixture(t);
  const discard = ['._package.json', '.next/._server', 'node_modules/typescript/lib/typescript.js', 'node_modules/next/dist/compiled/amphtml-validator/index.js', 'node_modules/next/dist/compiled/next-devtools/index.js', 'node_modules/next/dist/server/capsize-font-metrics.json', 'public/icons/yytv-icon.png', 'node_modules/onnxruntime-node/lib/binding.ts', 'node_modules/onnxruntime-node/script/install.js', 'node_modules/onnxruntime-common/lib/env.ts', 'node_modules/onnxruntime-common/dist/cjs/env.d.ts', 'node_modules/onnxruntime-common/dist/esm/env.js.map', 'node_modules/onnxruntime-node/README.md'];
  const keep = ['server.js', 'package.json', 'book-ocr/common.onnx', 'book-ocr/common_old.onnx', 'book-ocr/LICENSE-ddddocr.txt', 'book-ocr/LICENSE-onnxruntime.txt', 'node_modules/onnxruntime-node/LICENSE', 'node_modules/onnxruntime-node/package.json', 'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node', 'node_modules/onnxruntime-node/dist/binding.js', 'node_modules/onnxruntime-common/dist/cjs/env.js', 'node_modules/onnxruntime-common/dist/esm/env.js', 'node_modules/next/dist/server/next.js', 'node_modules/@jitl/quickjs-wasmfile-release-asyncify/dist/emscripten-module.wasm', 'public/icons/icon-512.png', '.next/static/chunks/player.js'];
  for (const name of [...discard, ...keep]) await f.write(name);
  const result = await pruneServer(f.root); assert.equal(result.files, discard.length); assert.equal(result.bytes, discard.length * 7);
  for (const name of discard) assert.equal(await f.exists(name), false, name); for (const name of keep) assert.equal(await fs.readFile(path.join(f.root, name), 'utf8'), 'fixture', name);
  assert.equal((await pruneServer(f.root)).files, 0);
});
test('unexpected staging links fail the build instead of following them to outside files', async t => {
  const f = await fixture(t), outside = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-prune-outside-')); t.after(() => fs.rm(outside, { recursive: true, force: true })); await fs.writeFile(path.join(outside, 'keep'), 'safe'); await fs.symlink(outside, path.join(f.root, '._outside'));
  await assert.rejects(pruneServer(f.root), /symbolic/); assert.equal(await fs.readFile(path.join(outside, 'keep'), 'utf8'), 'safe');
});
