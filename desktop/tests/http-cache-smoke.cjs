// Real Chromium disk-cache round trip with an isolated profile and original local fixtures.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
if (process.env.YYTV_HTTP_WORKER) {
  const { app, session } = require('electron'); const profile = process.env.YYTV_HTTP_PROFILE;
  app.setPath('userData', profile); let report;
  if (process.env.YYTV_HTTP_DAYS) report = require('../http-cache.cjs').coldClear(profile, Date.now() - Number(process.env.YYTV_HTTP_DAYS) * 86400000);
  app.whenReady().then(async () => {
    for (const item of ['old', 'young']) await (await session.defaultSession.fetch(`${process.env.YYTV_HTTP_URL}/${item}`)).text();
    if (!process.env.YYTV_HTTP_DAYS) await session.defaultSession.cookies.set({ url: process.env.YYTV_HTTP_URL, name: 'persistent_fixture', value: 'keep', expirationDate: Date.now() / 1000 + 10000 });
    else assert.equal((await session.defaultSession.cookies.get({ name: 'persistent_fixture' }))[0]?.value, 'keep');
    await session.defaultSession.cookies.flushStore(); if (report) console.log(JSON.stringify(report)); app.quit();
  }).catch(e => { console.error(e); app.exit(1); });
} else (async () => {
  const http = require('node:http'), { execFile } = require('node:child_process'), { promisify } = require('node:util'), run = promisify(execFile), hits = { old: 0, young: 0 };
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-http-native-')));
  const server = http.createServer((req, res) => { const name = req.url.slice(1); if (name in hits) hits[name]++; res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'public, max-age=31536000' }); res.end(`original ${name} fixture\n`.repeat(2000)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const worker = async (profile, days) => { const env = { ...process.env, YYTV_HTTP_WORKER: '1', YYTV_HTTP_PROFILE: profile, YYTV_HTTP_URL: url, YYTV_HTTP_DAYS: days ? String(days) : '' }; delete env.ELECTRON_RUN_AS_NODE; await run(require('electron'), [__filename], { env, timeout: 45000 }); };
  try {
    for (const days of [7, 30]) {
      const profile = path.join(root, String(days)); await fs.mkdir(profile); hits.old = hits.young = 0; await worker(profile);
      assert.deepEqual(hits, { old: 1, young: 1 }); const data = path.join(profile, 'Cache/Cache_Data'); let marked = 0;
      for (const name of await fs.readdir(data)) if (/^[a-f0-9]{16}_0$/.test(name)) {
        const file = path.join(data, name), body = (await fs.readFile(file)).toString('utf8');
        for (const kind of ['old', 'young']) if (body.includes(url + '/' + kind)) {
          const age = kind === 'old' ? days + 2 : 2, time = new Date(Date.now() - age * 86400000), prefix = name.slice(0, 16);
          for (const part of await fs.readdir(data)) if (part.startsWith(prefix + '_')) await fs.utimes(path.join(data, part), time, time); marked++;
        }
      }
      assert.equal(marked, 2); await worker(profile, days); assert.deepEqual(hits, { old: 2, young: 1 }); console.log(`PASS ${days}-day cold eviction: expired refetched, recent cache reused, Cookie retained`);
    }
  } finally { await new Promise(resolve => server.close(resolve)); await fs.rm(root, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
