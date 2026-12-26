// Run the built application from a custom location with an isolated profile and clipboard.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');

async function run() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yy-mcp-')));
  const bundle = path.join(root, '自定义 安装', 'YYTV.app');
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: path.join(root,'profile'), YYTV_BOOKSHELF_PORT: String(port) };
  for (const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','LIBRETV_DESKTOP_APP_DATA_DIR','GH_TOKEN','GITHUB_TOKEN']) delete env[key];
  let app;
  try {
    execFileSync('ditto', [path.resolve(__dirname, '../../dist/mac-arm64/YYTV.app'), bundle]);
    app = await _electron.launch({ executablePath: path.join(bundle,'Contents/MacOS/YYTV'), env, timeout:60000 });
    const page = await app.firstWindow();
    await page.waitForURL('https://libretv.localhost/**');
    await page.waitForSelector('[aria-label="首页推荐"]');
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', { value: async text => { window.testCopy = text; } });
    });
    await page.locator('.topbar-more > summary').click();
    await page.getByRole('button', { name: '设置', exact:true }).click();
    const drawer = page.getByRole('dialog', { name: '设置', exact:true });
    const tab = drawer.getByRole('tab', { name:'MCP', exact:true });
    await tab.click();
    const preview = drawer.locator('pre[aria-label="MCP 接入提示词"]');
    const toggle = drawer.getByRole('switch', { name: '启用 MCP 服务' });
    const url = 'http://127.0.0.1:' + port + '/api/bookshelf';
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(preview).toHaveCount(0);
    await assert.rejects(fetch(url), error => error.cause?.code === 'ECONNREFUSED');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(preview).toBeVisible();
    assert.equal((await fetch(url)).status, 200);
    const copy = async name => {
      await drawer.getByRole('button',{ name, exact:true }).click();
      return page.evaluate(() => window.testCopy);
    };
    const prompt = await copy('复制提示词');
    assert.equal(prompt, await preview.textContent());
    const raw = await copy('复制 JSON 配置');
    assert(prompt.includes(raw));
    const config = JSON.parse(raw).mcpServers['yytv-mcp'];
    assert.deepEqual(config, { command:path.join(bundle,'Contents/MacOS/yytv-mcp'), args:[], env:{ YYTV_BOOKSHELF_PORT:String(port) } });
    assert(await preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const request = { jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'settings-test',version:'1'}} };
    const result = execFileSync(config.command, config.args, { input: JSON.stringify(request)+'\n', env:config.env, encoding:'utf8',timeout:10000 });
    assert.equal(JSON.parse(result).result.serverInfo.name, 'yytv-mcp');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(preview).toHaveCount(0);
    await assert.rejects(fetch(url), error => error.cause?.code === 'ECONNREFUSED');
    console.log('PASS MCP default off, enable, prompt/JSON, custom port, launch, immediate shutdown');
  } finally {
    if (app) await app.close();
    await fs.rm(root,{recursive:true,force:true});
  }
}
run().catch(error => { console.error(error); process.exitCode=1; });
