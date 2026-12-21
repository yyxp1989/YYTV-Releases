(() => {
  const $ = selector => document.querySelector(selector);
  const video = $('video'), api = window.yytvPlayer, menu = $('.player-controls-menu');
  const stage = $('.player-stage'), toggle = $('.danmaku-icon-button'), bullets = $('#bullets');
  const settings = shortPlayerPreferences(localStorage);
  video.muted = settings.muted;
  const extras = $('#extras'), picker = $('#quality-menu'), resolution = $('#resolution');
  function showQuality(open) {
    picker.hidden = !open;
    resolution.setAttribute('aria-expanded', String(open));
    if (!open) return;
    menu.hidden = extras.hidden = true;
    const { videoWidth:w, videoHeight:h } = video;
    $('#dimensions').textContent = w ? '当前画面：' + Math.min(w,h) + 'P（' + w + ' × ' + h + '）' : '正在加载…';
    for (const item of picker.querySelectorAll('button')) {
      item.setAttribute('aria-checked', String(item.value === $('#quality').value));
    }
  }
  for (const option of $('#quality').options) {
    const item = document.createElement('button');
    item.setAttribute('role','menuitemradio');
    item.value = option.value;
    item.textContent = option.text;
    item.onclick = () => {
      showQuality(false);
      if ($('#quality').value === option.value) return;
      $('#quality').value = option.value;
      $('#quality').dispatchEvent(new Event('input'));
    };
    picker.querySelector('[role=menu]').append(item);
  }
  resolution.onclick = () => showQuality(picker.hidden);
  const save = () => localStorage.setItem('yytv-player-prefs', JSON.stringify(settings));
  let state, attempt = 0, idle, timeout, monitor, recovery = {}, quality, played = 0, last = 0;
  // macOS may deliver the PiP close pause on either side of the leave event.
  const closeGraceMs = 200;
  let pipPlaying = false, pipPauseAt = null, resumeUntil = 0;
  function resumeAfterPip() {
    resumeUntil = 0;
    if (state && started && !loading && video.paused && !video.ended && !video.error) {
      void video.play().catch(() => {});
    }
  }
  let messages = [], cursor = 0, lastLane = 0, loading, started = false;
  const command = (name, value = {}) => api.command(name, { ...value, watch: state?.watch });
  const icon = (id, path) => { $('#' + id).innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="' + path + '"/></svg>'; };
  icon('next','M5 4v16l12-8z M19 4v16');
  icon('options','M12 4v1m0 6v1m0 6v1');
  icon('mini','M2 4h20v16H2z M11 10h8v7h-8z');
  icon('full','M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6');
  const clock = value => Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2,'0');
  for (let rate = 4; rate >= .25; rate -= .25) $('#rate').add(new Option(rate + '×',rate));
  const speed = $('.yy-short-speed'), rates = $('.yy-short-speed-list');
  for (const option of $('#rate').options) {
    const button = document.createElement('button');
    button.setAttribute('role','menuitemradio');
    button.textContent = option.text;
    button.onclick = event => {
      $('#rate').value = option.value;
      $('#rate').dispatchEvent(new Event('input'));
      speed.open = false;
      if (event.detail === 0) speed.querySelector('summary').focus();
    };
    rates.append(button);
  }
  speed.ontoggle = () => {
    if (!speed.open) return;
    menu.hidden = true;
    rates.querySelector('[aria-checked="true"]')?.scrollIntoView({ block:'center' });
  };
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest('.quality-picker')) showQuality(false);
    if (!extras.contains(e.target)) extras.hidden = true;
    if (!speed.contains(e.target)) speed.open = false;
    if (!menu.contains(e.target) && !$('#options').contains(e.target)) menu.hidden = true;
  });
  const canvas = $('canvas');
  let upscaler, videoBox;
  // The host can crop the stage or constrain portrait video independently of the window.
  new ResizeObserver(([entry]) => { videoBox = entry.contentRect; }).observe(video);
  function stopFilter() {
    if (!upscaler) return;
    upscaler.detachVideo();
    canvas.width = canvas.height = 1;
    stage.classList.remove('enhanced');
    upscaler = null;
    canvas.hidden = true;
  }
  // Keep the 2x CNN passes even when the final presentation surface is small.
  // Anime4K gates its upscaler on OUTPUT being >1.2x the source in both axes.
  function createUpscaler(VideoUpscaler, preset) {
    if (!VideoUpscaler.prototype.adjustCanvasSize) return new VideoUpscaler(preset);
    const [FirstPass, ...rest] = preset;
    class FullResolutionPass extends FirstPass {
      hook_MAIN(textures, framebuffer) {
        const output = textures.get('OUTPUT');
        output.width = video.videoWidth * 2;
        output.height = video.videoHeight * 2;
        super.hook_MAIN(textures, framebuffer);
      }
    }
    class DisplayUpscaler extends VideoUpscaler {
      adjustCanvasSize() {
        const w = video.videoWidth, h = video.videoHeight;
        if (!w || !h) return;
        const ratio = videoBox?.width && videoBox.height
          ? Math.min(2, devicePixelRatio * Math.min(videoBox.width / w, videoBox.height / h))
          : 2;
        const width = Math.max(1, Math.round(w * ratio));
        const height = Math.max(1, Math.round(h * ratio));
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
      }
    }
    return new DisplayUpscaler([FullResolutionPass, ...rest]);
  }
  function enhance() {
    const anime = $('#enhance').value === 'anime';
    $('#animeOptions').hidden = !anime;
    if (!anime || document.pictureInPictureElement === video) return stopFilter();
    if (upscaler || !video.videoWidth || !state) return;
    try {
      // The final video quad is opaque and has no edges that need multisampling.
      const gl = canvas.getContext('webgl', { alpha:false, antialias:false, depth:false, stencil:false });
      if (!gl || gl.isContextLost()) throw Error();
      const { VideoUpscaler, presets } = window.YYTVFilters;
      upscaler = createUpscaler(VideoUpscaler, presets[settings.animeLevel][settings.animeMode]);
      upscaler.attachVideo(video,canvas);
      upscaler.start();
      if (canvas.style.visibility !== 'visible') throw Error();
      canvas.hidden = false;
      stage.classList.add('enhanced');
    } catch {
      stopFilter();
      $('#enhance').value = settings.enhance = 'off';
      $('#animeOptions').hidden = true;
      save();
      notify('当前设备不支持 Anime4K');
    }
  }
  function apply() {
    video.defaultPlaybackRate = video.playbackRate = +$('#rate').value;
    speed.querySelector('summary').textContent = video.playbackRate + '×';
    [...rates.children].forEach((button,index) =>
      button.setAttribute('aria-checked',String(index === $('#rate').selectedIndex)));
    video.volume = +$('#vol').value;
    stage.dataset.pictureMode = $('#fit').value;
    $('#fit-note').textContent = $('#fit').value === 'width' ? '按画面宽度缩放。按剧单独记忆。' : '完整显示，随窗口缩放。按剧单独记忆。';
    $('output').textContent = $('#font').value + ' px';
    enhance();
    // Per-message opacity avoids compositing an entire translucent player-sized layer.
    bullets.style.setProperty('--bullet-opacity', $('#opacity').value);
    bullets.style.fontSize = $('#font').value + 'px';
    icon('mute',video.muted || !video.volume ? 'M3 9h4l5-4v14l-5-4H3z M16 9l6 6m0-6l-6 6':'M3 9h4l5-4v14l-5-4H3z M16 8q4 4 0 8m3-11q7 7 0 14');
  }
  for(const [key, fallback] of Object.entries({rate:1,vol:.5,quality:'auto',font:22,opacity:.8,fit:'contain',enhance:'off',animeLevel:'S',animeMode:'standard'})) {
    const el = $('#' + key);
    el.value = settings[key] ?? fallback;
    el.oninput = () => {
      if (key === 'animeLevel' || key === 'animeMode') {
        if (settings[key] === el.value) return;
        stopFilter();
      }
      if (key === 'fit' && state) settings['fit:' + state.id] = el.value;
      else settings[key] = el.value;
      if (key === 'vol') video.muted = settings.muted = false;
      save();
      apply();
      if (key === 'quality') { recovery = {}; open(video.currentTime, true, video.paused); }
    };
  }
  apply();
  // Keep the last decoded frame until the next episode presents its first frame.
  // Only allocate a still during a handoff, never on the playback hot path.
  let still, loadingHint, hintDeadline = 0, firstFrame = null;
  function cancelFirstFrame() {
    clearTimeout(timeout);
    if (firstFrame !== null) video.cancelVideoFrameCallback(firstFrame);
    firstFrame = null;
  }
  function frameReady() {
    cancelFirstFrame();
    releaseFrame();
  }
  function holdFrame() {
    if (still || video.readyState < 2 || document.pictureInPictureElement === video) return;
    const frame = document.createElement('canvas');
    frame.className = 'player-transition-frame';
    frame.width = video.videoWidth;
    frame.height = video.videoHeight;
    try {
      frame.getContext('2d', { alpha:false }).drawImage(video, 0, 0);
      canvas.after(frame);
      still = frame;
    } catch { /* A source can disappear while switching episodes. */ }
  }
  function releaseFrame() {
    if (!still) return;
    still.remove();
    still.width = still.height = 1;
    still = null;
  }
  function notify(text, retry = false) {
    clearTimeout(loadingHint);
    $('#message span').textContent = text;
    $('.player-placeholder-actions').hidden = !retry;
  }
  function recover(code, denied = false) {
    if (!state || loading || video.ended) return;
    cancelFirstFrame();
    const action = coreMediaRecovery({ code, denied, quality, automatic: $('#quality').value === 'auto', online:true, recovery });
    if (action) {
      recovery[action] = true;
      open(video.currentTime || state.start, true, state.keepPaused, false, action);
    } else {
      monitor = null;
      video.pause();
      releaseFrame();
      notify('本集暂时无法播放', true);
    }
  }
  async function open(time, fresh, keepPaused = false, switching = false, retry = null) {
    state.keepPaused = keepPaused;
    pipPlaying = false;
    pipPauseAt = null;
    resumeUntil = 0;
    const ticket = ++attempt;
    state.start = time;
    stopFilter();
    loading = true;
    cancelFirstFrame();
    monitor = null;
    video.onloadedmetadata = null;
    video.onerror = null;
    video.pause();
    if (video.hasAttribute('src')) {
      video.removeAttribute('src');
      video.load();
    }
    // One grace period for the entire handoff, including reconnect and fallback.
    if (switching || retry) {
      if (!hintDeadline) hintDeadline = performance.now() + 800;
      notify('');
      loadingHint = setTimeout(() => {
        if (ticket === attempt) notify(retry ? '正在恢复播放…' : '正在加载…');
      }, Math.max(0, hintDeadline - performance.now()));
    } else notify(fresh ? '正在恢复播放…' : '正在加载…');
    const selected = $('#quality').value;
    quality = recovery.downgraded || selected === '720p' ? '720p' : '1080p';
    const result = await command('source', { quality, fresh, retry, exact720: quality === '720p', exact1080: selected === '1080p' }).catch(() => null);
    if (ticket !== attempt) return;
    loading = false;
    if (!result?.src) return recover(2, result?.denied);
    quality = result.quality;
    resolution.textContent = quality === 'auto' ? '自动' : quality.toUpperCase();
    video.onerror = () => {
      if (ticket === attempt && video.error) recover(video.error.code || 2);
    };
    video.onloadedmetadata = () => {
      if (ticket !== attempt) return;
      if (time > 0 && time < video.duration - .5) video.currentTime = time;
      apply();
      if (keepPaused) {
        hintDeadline = 0;
        releaseFrame();
        clearTimeout(timeout);
        notify('');
        return;
      }
      video.play().catch(e => { if (ticket === attempt && e.name !== 'AbortError') recover(3); });
    };
    video.defaultPlaybackRate = Number(settings.rate) || 1;
    video.src = result.src;
    timeout = setTimeout(() => { if (ticket === attempt) recover(2); }, 12000);
  }
  function progress(extra = {}) {
    if (!state || !video.duration || loading || (video.ended && !extra.ended)) return;
    return command('progress', { time: video.currentTime, duration: video.duration, played, ...extra }).catch(() => {});
  }
  window.yytvCloseShortPlayback = async (dispose = false) => {
    await progress({ paused:true });
    if (dispose) reset();
  };
  function reset(switching = false) {
    ++attempt;
    clearTimeout(loadingHint);
    hintDeadline = 0;
    if (!switching) {
      clearTimeout(idle);
      releaseFrame();
    }
    stopFilter();
    cancelFirstFrame();
    monitor = null;
    loading = true;
    video.onerror = null;
    video.onloadedmetadata = null;
    speed.open = false;
    stage.classList.toggle('system-pip', document.pictureInPictureElement === video);
    showQuality(false);
    extras.hidden = true;
    video.pause();
    video.removeAttribute('src');
    video.load();
    bullets.replaceChildren();
    messages = [];
    cursor = played = last = 0;
    started = false;
    recovery = {};
    state = null;
    syncMiniDanmaku();
    menu.hidden = true;
  }
  api.onStop(() => { reset(); $('main').hidden = true; });
  api.onTarget(target => { if (target.autoplay !== undefined) $('#auto').checked = target.autoplay; });
  api.onPlay(target => {
    const switching = !!state && state.id === target.id && state.episode !== target.episode;
    if (switching) holdFrame();
    reset(switching);
    if (!switching) showControls();
    state = target;
    $('#fit').value = (settings['fit:' + state.id] ?? localStorage.getItem('hongguo:picture-mode:' + state.id)) === 'width' ? 'width' : 'contain';
    $('main').hidden = false;
    $('.player-now-title strong').textContent = target.title;
    $('.player-now-title span').textContent = '第 ' + target.episode + ' / ' + target.total + ' 集';
    $('#next').disabled = !target.next;
    open(target.start,target.fresh,false,switching);
    loadMessages();
  });
  const warm = () => { if (state && window.yytvShortPrefetch?.id === state.id) command('warm', { enabled:window.yytvShortPrefetch.enabled }); };
  window.addEventListener('yytv-short-prefetch', warm);
  // On macOS, Chromium drops frames at high playback rates with its default
  // audio clock. Reuse one Web Audio clock for this element across episodes.
  let audioClock, audioSource;
  async function syncAudioClock() {
    if (video.paused || !navigator.platform.startsWith('Mac') || !window.AudioContext) return;
    if (!audioClock && video.playbackRate <= 1) return;
    try {
      // Video playback can use longer output buffers than interactive audio.
      audioClock ??= new AudioContext({ latencyHint: 'playback' });
      if (audioClock.state !== 'running') await audioClock.resume();
      if (!audioSource && !video.paused && audioClock.state === 'running') {
        audioSource = audioClock.createMediaElementSource(video);
        audioSource.connect(audioClock.destination);
      }
    } catch {
      // Leave native audio intact if the platform cannot route this element.
      if (!audioSource && audioClock) {
        void audioClock.close().catch(() => {});
        audioClock = null;
      }
    }
  }
  video.onratechange = syncAudioClock;
  video.onplay = syncAudioClock;
  video.onplaying = () => {
    if (stage.classList.contains('system-pip')) {
      pipPlaying = true;
      pipPauseAt = null;
    }
    if (!state) return;
    state.keepPaused = false;
    $('#play').setAttribute('aria-label','暂停');
    hintDeadline = 0;
    notify('');
    for (const animation of bullets.getAnimations({subtree:true})) animation.play();
    enhance();
    monitor = createPlaybackHealthMonitor(() => { recovery = {}; });
    if (!started) { started = true; progress({ start:true }); warm(); }
    const tick = attempt;
    if (firstFrame !== null) video.cancelVideoFrameCallback(firstFrame);
    firstFrame = video.requestVideoFrameCallback(() => {
      if (tick === attempt) frameReady();
    });
    icon('play','M7 4v16m10-16v16');
  };
  video.onpause = () => {
    if (video.paused && stage.classList.contains('system-pip')) pipPauseAt = performance.now();
    if (video.paused && performance.now() < resumeUntil) resumeAfterPip();
    if (!video.paused) return;
    if (audioClock && video.paused) void audioClock.suspend().catch(() => {});
    $('#play').setAttribute('aria-label','播放');
    for (const animation of bullets.getAnimations({subtree:true})) animation.pause();
    if (started && !loading && !video.ended) {
      progress({ paused:true });
      clearTimeout(timeout);
    }
    icon('play','M6 4v16l13-8z');
  };
  video.onended = async () => {
    const current = state;
    await progress({ ended:true });
    if (current && state === current && video.ended && $('#auto').checked) command('advance');
  };
  video.ontimeupdate = () => {
    if (!Number.isFinite(video.duration)) return;
    // An occluded WebContents can present frames without delivering a compositor callback.
    if (firstFrame !== null && video.readyState >= 2 && video.videoWidth && !video.seeking) {
      const frames = video.getVideoPlaybackQuality();
      if (frames.totalVideoFrames > frames.droppedVideoFrames) frameReady();
    }
    $('#seek').value = 100 * video.currentTime / video.duration;
    const label = $('.player-controls-time');
    const time = clock(video.currentTime) + ' / ' + clock(video.duration);
    if (label.textContent !== time) label.textContent = time;
    if (video.currentTime > last && video.currentTime - last < 2) played += video.currentTime - last;
    last = video.currentTime;
    if (bullets.hidden || !settings.danmaku || video.paused || document.pictureInPictureElement === video) return;
    const startX = innerWidth;
    while (cursor < messages.length && messages[cursor].time <= last) {
      const row = messages[cursor++];
      if (row.time < last - .65 || bullets.childElementCount >= 32) continue;
      const el = document.createElement('span');
      el.textContent = row.text.slice(0,200);
      el.style.color = row.color;
      el.style.top = (6 + (lastLane++ % 9) * 6) + '%';
      bullets.append(el);
      const animation = el.animate([{ transform:'translateX(' + startX + 'px)' },{ transform:'translateX(-100%)' }], 8000);
      animation.onfinish = () => el.remove();
    }
  };
  function alignMessages() {
    bullets.replaceChildren();
    cursor = messages.findIndex(r => r.time >= video.currentTime);
    if (cursor < 0) cursor = messages.length;
  }
  video.onseeking = alignMessages;
  setInterval(() => { if (!video.paused && started) progress(); }, 5000);
  setInterval(() => {
    if (!monitor || video.paused || video.seeking || loading) return;
    const stats = video.getVideoPlaybackQuality();
    const buffer = video.buffered;
    const fault = monitor({ now:performance.now(), time:video.currentTime, rate:video.playbackRate,
      bufferedMs: buffer.length ? (buffer.end(buffer.length-1)-video.currentTime)*1000 : 0,
      frames:stats.totalVideoFrames,dropped:stats.droppedVideoFrames,presented:stats.totalVideoFrames-stats.droppedVideoFrames,
      hasPicture:video.videoWidth>0,ready:video.readyState,canDowngrade:quality==='1080p' && $('#quality').value==='auto' });
    if (fault) recover(fault.reason==='buffering' ? 2 : 3);
  }, 1500);
  let messageRequest = 0, messagesReady = false, inMini = false;
  function syncMiniDanmaku() {
    const suspended = inMini || stage.classList.contains('system-pip');
    if (suspended === bullets.hidden) return;
    bullets.hidden = toggle.disabled = suspended;
    $('#mix').disabled = suspended;
    if (suspended) {
      ++messageRequest;
      bullets.replaceChildren();
    } else if (messagesReady) {
      alignMessages();
    } else if (state) {
      void loadMessages();
    }
  }
  const videoSize = () => ({ width: video.videoWidth, height: video.videoHeight });
  function syncMiniSize() {
    if (inMini && state && video.videoWidth && video.videoHeight) void command('mini-size', videoSize());
  }
  video.addEventListener('resize', syncMiniSize);
  api.onMini(({ enabled }) => {
    inMini = enabled;
    if (enabled) {
      menu.hidden = true;
      showQuality(false);
    }
    syncMiniSize();
    syncMiniDanmaku();
  });
  async function loadMessages() {
    const request = ++messageRequest;
    const current = state;
    toggle.setAttribute('aria-pressed', String(!!settings.danmaku));
    bullets.replaceChildren();
    messages = [];
    messagesReady = false;
    if (!current || !settings.danmaku || bullets.hidden) return;
    const result = await command('danmaku').catch(() => null);
    if (state !== current || request !== messageRequest) return;
    messages = result?.items || [];
    alignMessages();
    if ($('#mix').checked) {
      let page, count = 0;
      do {
        page = await api.comments({ cursor:page?.next_cursor }).catch(() => null);
        if (!page || state !== current || request !== messageRequest || !$('#mix').checked) return;
        messages.push(...page.items.map(row => ({ time: (count++ * 2) % (video.duration || 90), text:row.content, color:'#fff' })));
        messages.sort((a,b)=>a.time-b.time);
      } while (page.has_more && count < 500 && page.items.length);
    }
    messagesReady = true;
  }
  toggle.onclick = () => { settings.danmaku = !settings.danmaku; save(); loadMessages(); };
  $('#mix').onchange = loadMessages;
  $('#auto').onchange = e => api.command('autoplay-state',e.target.checked);
  $('#seek').oninput = e => { if (video.duration) video.currentTime = e.target.value * video.duration / 100; };
  $('#play').onclick = video.onclick = () => {
    resumeUntil = 0;
    if (video.paused) return video.play().catch(()=>{});
    pipPlaying = false;
    video.pause();
  };
  $('#mute').onclick = () => { video.muted = settings.muted = !video.muted; save(); apply(); };
  $('#next').onclick = () => { progress({ paused:true }); api.command('episode',state.next); };
  $('#full').onclick = video.ondblclick = () => stage.requestFullscreen();
  window.addEventListener('hongguo-playback-settings', e => {
    if (state) state.mode = e.detail.picture_in_picture_mode;
  });
  stage.oncontextmenu = e => {
    e.preventDefault();
    menu.hidden = true;
    showQuality(false);
    extras.hidden = !extras.hidden;
  };
  $('#options').onclick = () => { menu.hidden = !menu.hidden; };
  video.addEventListener('enterpictureinpicture', () => {
    pipPlaying = !video.paused;
    pipPauseAt = null;
    resumeUntil = 0;
    menu.hidden = true;
    stage.classList.add('system-pip');
    syncMiniDanmaku();
    stopFilter();
    if (document.documentElement.classList.contains('yytv-short-fullscreen')) {
      void api.command('fullscreen',false);
    }
  });
  video.addEventListener('leavepictureinpicture', () => {
    stage.classList.remove('system-pip');
    const now = performance.now();
    if (pipPlaying && (pipPauseAt === null || now - pipPauseAt < closeGraceMs)) {
      if (video.paused) resumeAfterPip();
      else resumeUntil = now + closeGraceMs;
    }
    pipPlaying = false;
    syncMiniDanmaku();
    if (state) enhance();
  });
  $('#mini').onclick = async () => {
    if (!state) return;
    if (document.pictureInPictureElement) return document.exitPictureInPicture();
    if (state.mode === 'native' && document.pictureInPictureEnabled) {
      try { return await video.requestPictureInPicture(); } catch {}
    }
    await command('mini', videoSize());
  };
  let pinned = true;
  $('#pin').onclick = () => api.command('pin',pinned = !pinned);
  for (const id of ['export','reviews']) {
    $('#' + id).onclick = async () => {
      const current = state;
      try {
        if (await command('export', { reviews:id === 'reviews' }) && current === state) notify('导出完成');
      } catch { if (current === state) notify('暂无可导出的内容或保存失败'); }
      if (current === state) setTimeout(() => { if (state === current && !video.paused) notify(''); }, 2000);
    };
  }
  // Only user interaction reveals controls. Episode changes also emit pause/play.
  function scheduleHide() {
    clearTimeout(idle);
    idle = setTimeout(() => stage.classList.add('idle'), 1500);
  }
  function showControls() {
    stage.classList.remove('idle');
    scheduleHide();
  }
  let pointerX, pointerY;
  stage.onmousemove = event => {
    // Chromium can synthesize a stationary mousemove when the video layer changes.
    if (event.isTrusted && event.screenX === pointerX && event.screenY === pointerY) return;
    pointerX = event.screenX;
    pointerY = event.screenY;
    showControls();
  };
  stage.onmouseleave = () => {
    pointerX = pointerY = undefined;
    scheduleHide();
  };
  stage.addEventListener('pointerdown', showControls);
  // Capture before the overlay intercepts window fullscreen. Keyboard clicks keep focus.
  window.addEventListener('click', event => {
    if (!event.detail || !(event.target instanceof Element)) return;
    const control = event.target.closest('button, summary');
    if (control === document.activeElement && stage.contains(control)) control.blur();
  }, true);
  stage.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible')) showControls();
  });
  for (const [name,key] of [['播放 / 暂停','空格'],['长按临时 2 倍速','空格'],['快退 5 秒','←'],['快进 5 秒','→'],['上一集','↑'],['下一集','↓'],['切换连播','A'],['减速播放','S'],['加速播放','D'],['切换全屏','F']]) {
    const line = document.createElement('li');
    const hint = document.createElement('kbd');
    hint.textContent = key;
    line.append(name,hint);
    $('.yy-short-shortcuts ul').append(line);
  }
  let hold, boosted = false;
  document.onkeyup = e => {
    if (e.code !== 'Space' || !hold) return;
    clearTimeout(hold);
    hold = null;
    if (boosted) video.defaultPlaybackRate = video.playbackRate = +$('#rate').value;
    else $('#play').click();
    boosted = false;
  };
  document.onkeydown = e => {
    if (e.key === 'Escape') {
      speed.open = false;
      showQuality(false);
      extras.hidden = menu.hidden = true;
    }
    if (!state || e.target.matches('input,select,button,summary')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) hold = setTimeout(() => { boosted = true; video.playbackRate = 2; },300);
    }
    if (e.code === 'KeyA') $('#auto').click();
    if (e.code === 'KeyS' || e.code === 'KeyD') {
      $('#rate').value = Math.min(4,Math.max(.25, +$('#rate').value + (e.code === 'KeyS' ? -.25 : .25)));
      $('#rate').dispatchEvent(new Event('input'));
    }
    if (e.key === 'ArrowDown') $('#next').click();
    if (e.key === 'ArrowUp' && state.previous) api.command('episode',state.previous);
    if (e.key === 'ArrowRight') video.currentTime += 5;
    if (e.key === 'ArrowLeft') video.currentTime = Math.max(0,video.currentTime-5);
    if (e.code === 'KeyF') $('#full').click();
  };
})();
