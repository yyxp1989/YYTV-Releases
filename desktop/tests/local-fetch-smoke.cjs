const { _electron } = require('@playwright/test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-transport-'));
  const sample = Buffer.alloc(1024 * 1024, 0x61);
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    if (req.url === '/post') {
      let size = 0;
      req.on('data', data => { size += data.length; });
      req.on('end', () => res.end(String(size)));
      return;
    }
    res.writeHead(200, {
      'Content-Length': sample.length,
      'Content-Type': 'application/octet-stream',
      'Connection': 'close',
    });
    if (req.url === '/truncated') {
      res.write(sample.subarray(0, 128 * 1024));
      setTimeout(() => res.destroy(), 50);
    } else {
      res.end(sample);
    }
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let electron;
  try {
    const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    const moduleRoot = process.env.YYTV_TEST_APP
      ? path.resolve(process.env.YYTV_TEST_APP, '../../Resources/app.asar')
      : path.resolve(__dirname, '..');
    const entry = path.join(profile, 'main.cjs');
    await fs.writeFile(entry, [
      "const {app,BrowserWindow}=require('electron');",
      "globalThis.testLocalFetch=require(" + JSON.stringify(path.join(moduleRoot, 'local-fetch.cjs')) + ").localFetch;",
      "app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{sandbox:true}});win.loadURL('about:blank')});",
    ].join('\n'));
    electron = await _electron.launch({
      executablePath: require('electron'),
      args: [entry],
      env,
      timeout: 45000,
    });
    await electron.firstWindow();
    const result = await electron.evaluate(async (_electronModule, origin) => {
      const localFetch = globalThis.testLocalFetch;
      for (let i = 0; i < 10; i++) {
        const response = await localFetch(origin + '/complete');
        await new Promise(resolve => setTimeout(resolve, 40));
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== 1024 * 1024 || bytes.some(byte => byte !== 0x61)) throw Error('Incomplete transfer');
      }
      const abandon = await localFetch(origin + '/complete');
      await abandon.body.cancel();
      let truncated = false;
      try {
        const partial = await localFetch(origin + '/truncated');
        await partial.arrayBuffer();
      } catch { truncated = true; }
      const abort = new AbortController();
      const response = await localFetch(origin + '/complete', { signal: abort.signal });
      abort.abort();
      let cancelled = false;
      try { await response.arrayBuffer(); } catch { cancelled = true; }
      const upload = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(128 * 1024));
          controller.close();
        },
      });
      const posted = await localFetch(origin + '/post', { method: 'POST', body: upload, duplex: 'half' });
      if (await posted.text() !== '131072') throw Error('Streaming upload failed');
      return { cancelled, truncated, upload: true };
    }, 'http://127.0.0.1:' + server.address().port);
    assert.equal(result.cancelled, true);
    assert.equal(result.truncated, true);
    assert.equal(result.upload, true);
    console.log('PASS native local HTTP: delayed reads after socket close, cancellations, truncated bodies and streamed POST');
  } finally {
    await electron?.close();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
