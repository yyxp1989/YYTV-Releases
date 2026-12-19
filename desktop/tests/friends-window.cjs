const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const readline = require('node:readline');
const { _electron, chromium } = require('@playwright/test');

const executable = process.env.YYTV_TEST_APP;
const binary = process.env.YYTV_TEST_FRIENDS_SERVICE;
const report = process.env.YYTV_FRIENDS_REPORT;
if (!executable || !binary) throw new Error('请指定 YYTV_TEST_APP 和 YYTV_TEST_FRIENDS_SERVICE');
const screenshot = (page, name) => report && page.screenshot({ path: path.join(report,name), timeout: 5000 });
const top = page => page.getByRole('button', { name: /^我的影院/ });
const dialog = page => page.getByRole('dialog', { name: '我的影院' });
const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const nameA = '预览甲', nameB = '预览乙', nameC = '预览丙';
const sourceTitle = '星海回响';
const firstNote = '看完以后聊聊配乐。';
const reply = '我也喜欢片尾那段音乐。';

(async () => {
  if (report) await fs.mkdir(report, { recursive: true });
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-partners-window-'));
  const data = path.join(temporary, 'service');
  const child = spawn(binary, [], {
    env: { ...process.env, YYTV_FRIENDS_PUBLIC_ORIGIN: undefined, YYTV_FRIENDS_TRUST_PROXY: undefined, YYTV_FRIENDS_BIND: '127.0.0.1:0', YYTV_FRIENDS_DATA: data, YYTV_FRIENDS_PREVIEW: '1' },
    stdio: ['ignore','pipe','inherit'],
  });
  const lines = readline.createInterface({ input: child.stdout });
  const apps = new Map();
  let browser;
  let latest;
  try {
    const [ready] = await once(lines, 'line', { signal: AbortSignal.timeout(10_000) });
    const origin = 'http://' + /127\.0\.0\.1:\d+$/.exec(ready)[0];
    const launch = async profile => {
      const env = { ...process.env, YYTV_FRIENDS_SERVER: origin, LIBRETV_DESKTOP_DATA_DIR: path.join(temporary, profile) };
      for (const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','GH_TOKEN','GITHUB_TOKEN','LIBRETV_DESKTOP_APP_DATA_DIR']) delete env[key];
      const app = await _electron.launch({ executablePath: executable, env, timeout: 30_000 });
      const page = await app.firstWindow();
      apps.set(page, app);
      latest = page;
      page.setDefaultTimeout(15_000);
      page.on('pageerror', error => console.error('page error',error.message));
      await page.waitForURL('https://libretv.localhost/**');
      await page.waitForFunction(() => typeof window.libreTVDesktop?.friends === 'function');
      return page;
    };
    const open = async page => {
      latest = page;
      if (!await dialog(page).isVisible()) await top(page).click();
      const tab = dialog(page).getByRole('tab', { name: /^观影好友/ });
      if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
      return dialog(page);
    };
    const browserConfirm = async (email, action, fillPassword) => {
      const link = (await fs.readFile(path.join(data, 'mail-preview', email + '.' + action + '.link'), 'utf8')).trim();
      browser ??= await chromium.launch({ channel: 'chrome', headless: true });
      const mail = await browser.newPage();
      await mail.goto(link);
      if (fillPassword) await mail.getByLabel('新密码').fill(fillPassword);
      await button(mail, fillPassword ? '保存新密码' : '确认邮箱').click();
      await mail.getByRole('status').getByText(fillPassword ? /密码已重置/ : /邮箱已确认/).waitFor();
      await mail.close();
    };
    const provision = async (page, alias, email, click) => {
      const box = await open(page);
      await button(box, '个人资料').click();
      await box.getByLabel('昵称').fill(alias);
      await button(box.getByRole('region', { name: '个人资料' }), '保存').click();
      await page.getByText('已保存个人资料').waitFor();
      const publicId = (await box.getByLabel('我的好友 ID').textContent()).trim();
      await button(box, '关闭个人资料').click();
      await click(box);
      const setup = box.getByRole('region', { name: '设置账号' });
      await setup.getByLabel('登录邮箱').fill(email);
      const field = setup.getByLabel('密码', { exact: true });
      for (const sample of ['12345', '1234567890123', 'abc!de', 'abc def', '中文密码小测试']) {
        await field.fill(sample);
        assert.equal(await field.evaluate(el => el.checkValidity()), false);
      }
      for (const sample of ['abcdef', 'ABCDEF', 'abcd@_123456', '123456']) {
        await field.fill(sample);
        assert.equal(await field.evaluate(el => el.checkValidity()), true);
      }
      await button(setup,'显示密码').click();
      assert.equal(await field.getAttribute('type'), 'text');
      await button(setup,'隐藏密码').click();
      assert.equal(await field.getAttribute('type'), 'password');
      await button(setup, '完成设置').click();
      await setup.waitFor({ state: 'hidden' });
      await assert.rejects(fs.access(path.join(data, 'mail-preview', email + '.bind.link')), {code:'ENOENT'});
      return publicId;
    };
    const create = async (box, name) => {
      const form = box.getByRole('region', { name: '创建圈子' });
      await form.getByLabel('圈子名称').fill(name);
      await button(form, '创建').click();
      await button(box, '成员和设置').waitFor();
    };
    const invite = async (box, name) => {
      await button(box, '成员和设置').click();
      const manager = box.getByRole('region', { name });
      await button(manager, '生成邀请码').click();
      const result = await manager.getByLabel('圈子邀请码').textContent();
      await button(manager, `关闭${name}`).click();
      return result;
    };
    const a = await launch('alpha'), b = await launch('beta'), c = await launch('gamma');
    const idA = await provision(a, nameA, 'a@example.test', box => button(box, '关注好友').click());
    const db = await open(b);
    const idB = await provision(b, nameB, 'b@example.test', box => button(box, '关注好友').click());
    await provision(c, nameC, 'c@example.test', async box => {
      await button(box, /^观影圈/).click();
      await button(box, '加入圈子').click();
    });
    console.log('three Electron profiles set up without confirmation mail');
    const da = await open(a), dc = await open(c);
    await button(da,"广场").click();
    await button(da,"查看我的公开简介").click();
    const intro=a.getByRole("dialog",{name:"用户简介"});
    await intro.getByText(nameA,{exact:true}).waitFor();
    await intro.getByText(idA,{exact:true}).waitFor();
    assert.equal(await intro.getByRole("button").count(), 1);
    assert.ok(!(await intro.innerText()).includes("a@example.test"));
    await button(intro,"关闭简介").click();
    await button(da,"查看简介 "+idB).click();
    await intro.getByText(nameB,{exact:true}).waitFor();
    await button(intro,"关闭简介").click();
    await screenshot(a,"square.png");
    await button(da,"关注好友").click();
    const add = da.getByRole('region', { name: '关注好友' });
    await add.getByLabel('好友 ID 或邮箱').fill(idB);
    await button(add, '查找好友').click();
    await add.getByText(nameB, { exact: true }).waitFor();
    await button(add, '关注').click();
    await button(da,'关闭关注好友').click();
    await button(db,'关闭关注好友').click();
    await button(db, '粉丝列表').click();
    const requests = db.getByRole('region', { name: '粉丝列表' });
    await requests.getByText(nameA, { exact: true }).waitFor();
    await button(requests, '回关').click();
    await requests.getByText('互关',{exact:true}).waitFor();
    await button(da, /^观影圈/).click();
    await button(da, '创建圈子').click();
    await create(da, '追番小队');
    const one = await invite(da, '追番小队');
    await button(da,'观影圈').click();
    await button(da, '创建圈子').click();
    await create(da, '周末放映室');
    const two = await invite(da, '周末放映室');
    const join = async (box, code, name) => {
      await button(box, /^观影圈/).click();
      if (!await box.getByRole('region', { name: '加入圈子' }).isVisible()) await button(box, '加入圈子').click();
      const form = box.getByRole('region', { name: '加入圈子' });
      await form.getByLabel('圈子邀请码').fill(code);
      await button(form, '查看圈子').click();
      await form.getByText(new RegExp(name)).waitFor();
      await button(form, '申请加入').click();
      await form.getByText(/等待圈内审批/).waitFor();
    };
    await join(db,one,'追番小队');
    await join(dc,two,'周末放映室');
    const approve = async (box, group, user) => {
      await button(box,new RegExp('^'+group)).click();
      await button(box,'成员和设置').click();
      const manager = box.getByRole('region',{name:group});
      const request = manager.getByRole('region',{name:'入圈申请'});
      await request.getByText(user,{exact:true}).waitFor();
      await button(request,'同意').click();
      await request.waitFor({state:'hidden'});
      await button(manager,`关闭${group}`).click();
    };
    await approve(da,'追番小队',nameB);
    await approve(da,'周末放映室',nameC);
    for (const box of [da,db,dc]) await button(box,'关闭我的影院').click();

    latest = a;
    await a.evaluate(async title => new Promise((resolve, reject) => {
      const db = indexedDB.open('libretv');
      db.onerror = () => reject(db.error);
      db.onsuccess = () => {
        const tx = db.result.transaction(['history'], 'readwrite');
        tx.objectStore('history').put({ id: 'partners-fixture:11', title, sourceKey: 'partners-fixture', vodId: '11',
          kind: 'movie', year: '2026', episodeIndex: 0, totalEpisodes: 1, playbackPosition: 75, duration: 6000, timestamp: Date.now() });
        tx.oncomplete = () => { db.result.close(); resolve(); };
        tx.onerror = () => { db.result.close(); reject(tx.error); };
      };
    }),sourceTitle);
    await a.reload();
    await a.getByRole('link', { name: new RegExp('继续观看 ' + sourceTitle) }).hover({ timeout: 20_000 });
    await button(a,`推荐《${sourceTitle}》`).click();
    const composer = da.getByRole('form',{name:'推荐影片'});
    for (const destination of ['追番小队','周末放映室',nameB]) await composer.getByRole('checkbox',{name:destination}).check();
    await composer.getByLabel('推荐理由').fill(firstNote);
    await button(composer,'发送推荐').click();
    await a.getByText('已发送推荐',{exact:true}).waitFor();
    console.log('unified composer delivered to one friend and two circles');

    await top(b).getAttribute('aria-label');
    await b.getByRole('button',{name:/我的影院.*2 条好友未读消息/}).waitFor({timeout:20_000});
    await open(b);
    await button(db,/^预览甲/).click();
    await button(db,/^好友推荐/).click();
    await db.getByText(firstNote,{exact:true}).waitFor();
    await button(db,/查看留言/).click();
    const conversation = db.getByRole('region',{name:`${sourceTitle}留言`});
    await conversation.getByLabel('留言',{exact:true}).fill(reply);
    await button(conversation,'发送留言').click();
    await conversation.getByText(reply,{exact:true}).waitFor();
    await open(c);
    await button(dc,/^周末放映室/).click();
    await dc.locator('.friend-context').getByText('周末放映室',{exact:true}).waitFor();
    assert.equal(await dc.getByText('追番小队',{exact:true}).count(),0);
    assert.equal(await dc.getByText(reply,{exact:true}).count(),0);
    await button(dc,/查看留言/).click();
    await dc.getByRole('region',{name:`${sourceTitle}留言`}).getByText(firstNote,{exact:true}).waitFor();
    await button(dc,'关闭留言').click();
    await apps.get(c).evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900,650));
    const dimensions = await dc.evaluate(node => {
      const tabs = node.querySelector('.friends-workspace [aria-label="好友栏目"]');
      const content = node.querySelector('.following-modal-content');
      const round = [...node.querySelectorAll('.friend-avatar')].filter(el => el.offsetWidth);
      return { tabs: tabs.scrollWidth, available: tabs.clientWidth, width: innerWidth,
        overflow: content.scrollWidth - content.clientWidth,
        avatars: round.length > 1 && round.every(el => el.offsetWidth === el.offsetHeight) };
    });
    assert.ok(dimensions.tabs <= dimensions.available && dimensions.width <= 920 && !dimensions.overflow && dimensions.avatars);
    await screenshot(c,'circle-preview.png');
    await open(a);
    await button(da,/^我的推荐/).click();
    const directCard = da.getByRole('article').filter({hasText:`我 推荐给 ${nameB}`});
    await button(directCard,/查看留言/).click();
    await da.getByRole('region',{name:sourceTitle+'留言'}).getByText(reply,{exact:true}).waitFor();
    await screenshot(a,'private-recommendation-preview.png');

    const extra = await launch('secondary-device');
    const de = await open(extra);
    await button(de,'个人资料').click();
    await button(de,'账号安全').click();
    await button(de,'登录已有账号').click();
    const login = de.getByRole('region',{name:'登录账号'});
    await login.getByLabel('邮箱',{exact:true}).fill('a@example.test');
    await login.getByLabel('密码',{exact:true}).fill('123456');
    await button(login,'登录').click();
    await extra.waitForFunction(async () => (await window.libreTVDesktop.friends('status',{})).account?.name === '预览甲');
    await button(de,/^我的推荐/).click();
    await de.getByText(firstNote,{exact:true}).first().waitFor();
    const dbFixture = new DatabaseSync(path.join(data,'friends.sqlite'));
    dbFixture.prepare('UPDATE rate_windows SET since=?').run(Date.now()-120_000);
    dbFixture.close();
    await button(de,'个人资料').click();
    await button(de,'账号安全').click();
    await button(de,'退出登录').click();
    await button(de,'登录已有账号').click();
    await button(login,'忘记密码').click();
    const recovery = de.getByRole('region',{name:'找回密码'});
    await recovery.getByLabel('邮箱',{exact:true}).fill('a@example.test');
    await button(recovery,'发送重置邮件').click();
    await recovery.getByText(/我们会发送重置邮件/).waitFor();
    await browserConfirm('a@example.test','reset','New_test@9');
    await button(recovery,'返回登录').click();
    await login.getByLabel('密码',{exact:true}).fill('New_test@9');
    await button(login,'登录').click();
    await extra.waitForFunction(async () => (await window.libreTVDesktop.friends('status',{})).account?.name === '预览甲');
    const previous = apps.get(extra);
    await previous.close();
    apps.delete(extra);
    const restored = await launch('secondary-device');
    await restored.waitForFunction(async () => (await window.libreTVDesktop.friends('status', {})).account?.name === '预览甲');
    const vault = path.join(temporary, 'secondary-device', 'LocalKeys', 'Friends');
    for (const name of ['session.key', 'session.json']) assert.equal((await fs.stat(path.join(vault, name))).mode & 0o777, 0o600);
    console.log('PASS desktop setup and recovery, circle approval, share/reply isolation, narrow layout and local session restart');
  } catch (error) {
    console.error(error.message);
    if (latest && report) await screenshot(latest,'window-failure.png').catch(() => {});
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
    await Promise.allSettled([...apps.values()].map(app => app.close()));
    if (child.exitCode === null && !child.signalCode) { const end = once(child,'exit'); child.kill(); await end; }
    lines.close();
    await fs.rm(temporary,{recursive:true,force:true});
  }
})();
