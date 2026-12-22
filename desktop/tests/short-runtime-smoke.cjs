// Run with Electron and a public two-or-more-episode title in the packaged app.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const resources = path.resolve(process.argv[3] || 'dist/mac-arm64/YYTV.app/Contents/Resources');
const id = process.argv[2];
assert.match(id, /^\d{6,30}$/, '请传入可播放的短剧 ID');
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'yytv-player-test-'));
app.setPath('userData',profile);
app.dock.hide();
const { Hongguo, registerHongguoSchemes } = require(path.join(resources,'app.asar/hongguo.cjs'));
registerHongguoSchemes();

async function check() {
  const win = new BrowserWindow({focusable:false,opacity:0.02,width:960,height:600});
  const host = new Hongguo({ resources,directory:path.join(profile,'short') });
  try {
    await host.open(win,{width:960,height:568,x:0,y:0,clipTop:0});
    const wc = host.view.webContents;
    wc.setAudioMuted(true);
    const run = expression => wc.executeJavaScript(expression);
    const wait = async condition => {
      const deadline = Date.now() + 20000;
      while (!await run(condition)) {
        if (Date.now() > deadline) throw Error('等待超时 ' + condition);
        await sleep(150);
      }
    };
    assert.deepEqual(await run("Array.from(document.querySelectorAll('#quality-menu button'), b => b.value)"),
      ['auto','720p','1080p']);
    const prefs = await host.bridge('playback-prefs',{});
    assert.equal(prefs.playback_codec,'h265');
    assert.equal(prefs.picture_in_picture_mode,'native');
    assert.equal((await host.bridge('playback-prefs',{playback_codec:'h264'})).playback_codec,'h264');
    await host.bridge('playback-prefs',{playback_codec:'h265'});
    const { episodes } = await host.bridge('details',{id});
    const [first,second] = episodes.filter(ep=>!ep.locked);
    assert.ok(second,'需要至少两集可播放内容');
    const source = host.preparePlayerMedia.bind(host);
    const requests = [];
    host.preparePlayerMedia = async (...args) => {
      requests.push([args[1],args[3].fresh]);
      if (requests.length <= 3) throw Error('模拟网络失败');
      return source(...args);
    };
    await host.bridge('play',{id,episode:first.index});
    await wait("document.querySelector('.btn-primary').offsetWidth > 0");
    assert.deepEqual(requests,[['1080p',false],['1080p',true],['720p',true]]);
    await run("document.querySelector('.btn-primary').click()");
    const playing = "document.querySelector('video').currentTime > 1 && document.querySelector('video').videoWidth > 0";
    await wait(playing);
    assert.equal(requests[3][1],true);
    await run(`document.querySelector('.yy-short-speed summary').click();
      Array.from(document.querySelectorAll('.yy-short-speed-list button')).find(b=>b.textContent==='1.75×').click();
      document.querySelector('#next').click()`);
    await wait("document.querySelector('.player-now-title span').textContent === '第 " + second.index + " / " + episodes.length + " 集' && " + playing);
    assert.equal(host.playerTarget.episode,second.index);
    assert.equal(await run("document.querySelector('video').playbackRate"),1.75);
    const pausedAt = await run("document.querySelector('video').pause();document.querySelector('video').currentTime");
    await run("document.querySelector('#resolution').click();document.querySelector('#quality-menu [value=\"720p\"]').click()");
    await wait(playing + " && Math.min(document.querySelector('video').videoHeight,document.querySelector('video').videoWidth)===720");
    assert.equal(await run("document.querySelector('video').paused"),true);
    assert.ok(Math.abs(await run("document.querySelector('video').currentTime") - pausedAt) < 0.2);
    await run("document.querySelector('video').play()");
    // Use a dense fixture so the test doesn't depend on public comments.
    host.lvguo.episodeDanmaku = async () => ({
      items: Array.from({ length: 1800 }, (_, i) => ({ time:i / 10, text:String(i), color:'#fff' })),
    });
    const active = "document.querySelector('.danmaku-icon-button').getAttribute('aria-pressed')==='true'";
    const empty = "document.querySelector('#bullets').hidden && !document.querySelector('#bullets').childElementCount";
    const showing = "!document.querySelector('#bullets').hidden && document.querySelector('#bullets').childElementCount>0";
    await run("document.querySelector('.danmaku-icon-button').click()");
    await wait(showing + " && document.querySelector('#bullets').childElementCount===32");
    assert.deepEqual(await run("Array.from(document.querySelector('#enhance').options,o=>o.text)"),['原画','Anime4K 2×']);
    // A small output surface must still run the 2x CNN before the display pass.
    await run(`(() => {
      const canvas = document.querySelector('.video-enhancement-canvas');
      const gl = canvas.getContext('webgl', { alpha:false, antialias:false, depth:false, stencil:false });
      const draw = gl.drawArrays;
      let fullSizePasses = 0;
      gl.drawArrays = function (...args) {
        const [, , width, height] = gl.getParameter(gl.VIEWPORT);
        if (!gl.getParameter(gl.FRAMEBUFFER_BINDING)) {
          canvas.dataset.fullSizePasses = String(fullSizePasses);
          delete gl.drawArrays;
        } else if (Math.min(width, height) === 1440) {
          fullSizePasses++;
        }
        return draw.apply(this, args);
      };
      const select = document.querySelector('#enhance');
      select.value = 'anime';
      select.dispatchEvent(new Event('input'));
    })()`);
    await wait(`(() => {
      const video = document.querySelector('video');
      const canvas = document.querySelector('.video-enhancement-canvas');
      const box = video.getBoundingClientRect();
      const scale = Math.min(2, devicePixelRatio * Math.min(box.width / video.videoWidth, box.height / video.videoHeight));
      return !canvas.hidden && canvas.dataset.fullSizePasses !== undefined &&
        canvas.width === Math.round(video.videoWidth * scale) &&
        canvas.height === Math.round(video.videoHeight * scale);
    })()`);
    assert.equal(await run("document.querySelector('.video-enhancement-canvas').dataset.fullSizePasses"),
      '1', '720P 超分和高光限制应共用一次 1440P 绘制');
    // A shader can draw a valid but nearly black frame without a WebGL error.
    // Sample the same paused frame immediately after drawing, before compositing.
    const colorError = await run(`(() => {
      const video = document.querySelector('video');
      video.pause();
      const canvas = document.querySelector('.video-enhancement-canvas');
      const probe = document.createElement('canvas');
      probe.width = 128;
      probe.height = 72;
      const ctx = probe.getContext('2d', {willReadFrequently:true});
      const pixels = source => {
        ctx.drawImage(source,0,0,probe.width,probe.height);
        return ctx.getImageData(0,0,probe.width,probe.height).data;
      };
      const set = (id,value) => {
        const select = document.getElementById(id);
        select.value = value;
        select.dispatchEvent(new Event('input'));
      };
      const original = pixels(video);
      set('enhance','off');
      set('enhance','anime');
      if (canvas.hidden) throw Error('未开启增强');
      const frame = pixels(canvas);
      const error = [0,0,0];
      for (let i=0; i<frame.length; i++) {
        if (i%4 !== 3) error[i%4] += Math.abs(frame[i]-original[i]);
      }
      set('enhance','off');
      return Math.max(...error)/(probe.width*probe.height);
    })()`);
    assert.ok(colorError < 15, 'Anime4K 颜色偏差 ' + colorError);
    await run("document.querySelector('video').play()");
    await wait("document.querySelector('.video-enhancement-canvas').width===1");
    const railVisible = "document.querySelector('.yy-short-rail').checkVisibility({visibilityProperty:true})";
    await run("document.querySelector('.player-stage').dispatchEvent(new MouseEvent('mouseleave'))");
    await wait(railVisible + " && getComputedStyle(document.querySelector('.player-controls')).opacity==='0'");
    async function checkRail() {
      await run("document.querySelector('.player-stage').dispatchEvent(new MouseEvent('mousemove'))");
      await wait(railVisible + " && getComputedStyle(document.querySelector('.player-controls')).opacity==='1'");
      assert.notEqual(await run("getComputedStyle(document.querySelector('video')).cursor"),'none');
      await wait("!(" + railVisible + ") && getComputedStyle(document.querySelector('.player-controls')).opacity==='0'");
      assert.equal(await run("getComputedStyle(document.querySelector('video')).cursor"),'none');
    }
    // Exercise the real controls without switching the user's macOS Space.
    let systemFullscreen = false;
    win.setFullScreen = value => { systemFullscreen = value; };
    win.isFullScreen = () => systemFullscreen;
    const click = id => wc.executeJavaScript("document.querySelector('#" + id + "').click()", true);
    // The hidden test window cannot receive native input. Reproduce mouse focus
    // before dispatching click, then send Space to the actual remaining focus.
    const mouseClick = id => run(`(() => {
      const button = document.getElementById('${id}');
      button.focus();
      button.dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true, detail:1 }));
    })()`);
    const checkSpace = async mode => {
      for (const paused of [true, false]) {
        await run(`for (const type of ['keydown', 'keyup']) document.activeElement.dispatchEvent(
          new KeyboardEvent(type, { code:'Space', key:' ', bubbles:true, cancelable:true }))`);
        await wait(mode + " && document.querySelector('video').paused===" + paused);
      }
    };
    const windowMode = "document.documentElement.classList.contains('yytv-short-window-fullscreen') && document.querySelector('#full').ariaLabel==='全屏'";
    const systemMode = "document.querySelector('#window').offsetWidth===0 && document.querySelector('#mini').offsetWidth>0 && document.querySelector('#full').ariaLabel==='退出全屏'";
    await click('options');
    assert.ok(await run(`(() => {
      const select = document.querySelector('#enhance');
      const menu = select.closest('.player-controls-menu');
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = getComputedStyle(select).font;
      const widest = Math.max(...Array.from(select.options, o => ctx.measureText(o.text).width));
      return select.clientWidth >= widest + 32 && menu.scrollWidth <= menu.clientWidth;
    })()`));
    await click('options');
    await mouseClick('window');
    await wait(windowMode);
    await checkSpace(windowMode);
    assert.ok(await run("document.querySelector('.player-now-title').getBoundingClientRect().left >= 90"));
    await checkRail();
    await mouseClick('full');
    await wait(systemMode);
    await checkSpace(systemMode);
    assert.ok(systemFullscreen && !host.playerFullscreen.windowOnly);
    await checkRail();
    await click('options');
    await host.bridge('playback-prefs',{picture_in_picture_mode:'custom'});
    await click('mini');
    await wait(empty);
    assert.ok(!systemFullscreen);
    assert.ok(!host.playerFullscreen);
    await wait("document.querySelector('.player-controls-menu').hidden && ['options','full','window','mini','resolution'].every(id=>document.getElementById(id).offsetWidth===0)");
    assert.equal(host.root.children.includes(host.view),false);
    assert.equal(host.player.small.contentView.children.includes(host.view),true);
    const videoSize = await run("({width:document.querySelector('video').videoWidth,height:document.querySelector('video').videoHeight})");
    const checkSize = async ({width, height}) => {
      await sleep(180);
      assert.ok(await run(`(() => {
        const slider = document.querySelector('#vol');
        const row = slider.closest('.player-controls-row');
        return slider.offsetWidth >= 56 && row.scrollWidth <= row.clientWidth
          && document.querySelector('#resolution').offsetWidth === 0
          && document.querySelector('#quality-menu').hidden
          && document.querySelector('#quality').value === '720p';
      })()`));
      const content = host.player.small.getContentBounds();
      assert.ok(Math.abs(content.width * height - content.height * width) <= Math.max(width, height),
        JSON.stringify({ content, width, height }));
      const view = host.view.getBounds();
      assert.equal(view.width, content.width);
      assert.equal(view.height, content.height);
      assert.ok(await run("Math.abs(document.querySelector('video').getBoundingClientRect().height - innerHeight) < 2"));
    };
    await checkSize(videoSize);
    await run("document.querySelector('#vol').value='0.37'; document.querySelector('#vol').dispatchEvent(new Event('input'))");
    assert.equal(await run("document.querySelector('video').volume"), 0.37);
    const rotated = {width:videoSize.height, height:videoSize.width};
    await host.player.action('mini-size',{watch:'previous', ...rotated});
    await checkSize(videoSize);
    await host.player.action('mini-size',{watch:host.player.watch, ...rotated});
    await checkSize(rotated);
    await run("document.querySelector('video').dispatchEvent(new Event('resize'))");
    await checkSize(videoSize);
    await sleep(650);
    assert.equal(await run(railVisible),false);
    assert.ok(await run(active + ' && ' + empty));
    host.player.small.close();
    assert.ok(!host.player.small);
    await wait("['options','full','window','mini','resolution'].every(id=>document.getElementById(id).offsetWidth>0)");
    await wait(showing);
    assert.equal(host.root.children.includes(host.view),true);
    await host.bridge('playback-prefs',{picture_in_picture_mode:'native'});
    await click('window');
    await wait(windowMode);
    await click('mini');
    await wait("!!document.pictureInPictureElement && getComputedStyle(document.querySelector('video')).opacity==='0' && getComputedStyle(document.querySelector('canvas')).display==='none'");
    await sleep(550);
    assert.ok(!host.playerFullscreen);
    assert.ok(await run(active + ' && ' + empty));
    // Simulate the pause sent by the system close button before leaving PiP.
    await run("document.querySelector('video').pause();document.exitPictureInPicture()");
    await wait(showing);
    await wait("getComputedStyle(document.querySelector('video')).opacity==='1' && !document.querySelector('video').paused");
    await click('full');
    await wait(systemMode);
    await click('mini');
    await wait("!!document.pictureInPictureElement");
    await wait(empty);
    assert.ok(!systemFullscreen);
    // Some systems notify the renderer of the close before the pause.
    await run("document.exitPictureInPicture().then(() => document.querySelector('video').pause())");
    await wait(showing);
    await wait("!document.querySelector('video').paused");
    await click('mini');
    await wait("!!document.pictureInPictureElement");
    await run("document.querySelector('video').pause()");
    await sleep(500);
    await run("document.exitPictureInPicture()");
    await sleep(320);
    assert.ok(await run("document.querySelector('video').paused"));
    await run("document.querySelector('video').play()");
    const frames = "document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames";
    await wait(frames + ' > ' + (await run(frames) + 10));
    await host.bridge('back',{});
    await sleep(600);
    const saved = host.store.playback[id];
    assert.equal(saved.vid_index,second.index);
    assert.ok(saved.currentTime > 0);
    await host.bridge('play',{id});
    await wait(playing + " && document.querySelector('video').currentTime > " + saved.currentTime);
    assert.equal(host.playerTarget.episode,second.index);
    await host.bridge('back',{});
    await sleep(500);
    console.log('重试、切集、倍速、720P、全屏切换、两种小窗、暂停与续播通过');
  } finally {
    await host.stop();
    win.destroy();
  }
}
app.whenReady().then(check).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => {
  fs.rmSync(profile,{recursive:true,force:true});
  app.exit(process.exitCode || 0);
});
