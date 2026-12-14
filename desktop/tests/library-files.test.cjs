const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { LibraryFiles } = require('../library-files.cjs');
async function fixture(t) { const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-library-files-'))); t.after(() => fs.rm(root, { recursive: true, force: true })); const service = new LibraryFiles(root); await service.initialize(); return { root, service }; }
test('downloads commit atomically, survive restart and forgetting keeps the actual file', async t => {
  const { root, service } = await fixture(t), file = path.join(root, '原创验收.txt'), id = await service.open(file);
  await service.write(id, new Uint8Array(Buffer.from('第一章\n原创正文'))); await assert.rejects(service.destination(id)); await service.close(id);
  const restart = new LibraryFiles(root); await restart.initialize(); assert.equal(await restart.destination(id), file); await restart.forget(id);
  assert.equal(await fs.readFile(file, 'utf8'), '第一章\n原创正文'); await assert.rejects(restart.destination(id)); await assert.rejects(restart.destination('../Cookies'));
});
test('cancel removes only .part, preserving an existing file selected for replacement', async t => {
  const { root, service } = await fixture(t), file = path.join(root, 'keep.cbz'); await fs.writeFile(file, 'old'); const id = await service.open(file);
  await service.write(id, new Uint8Array([1, 2])); await service.abortAll(); assert.equal(await fs.readFile(file, 'utf8'), 'old');
  assert.equal((await fs.readdir(root)).some(n => n.endsWith('.part')), false);
});
test('interrupted recorded temporary files are discarded on startup, completed downloads are retained', async t => {
  const { root, service } = await fixture(t), file = path.join(root, 'crash.txt'), id = 'a'.repeat(8) + '-aaaa-aaaa-aaaa-' + 'a'.repeat(12);
  const temp = path.join(root, `.crash.txt.${id}.part`); await fs.writeFile(temp, 'partial'); await fs.writeFile(file, 'keep');
  await fs.writeFile(service.file, JSON.stringify({ [id]: { destination: file, pending: true } })); await new LibraryFiles(root).initialize();
  await assert.rejects(fs.access(temp)); assert.equal(await fs.readFile(file, 'utf8'), 'keep');
});
