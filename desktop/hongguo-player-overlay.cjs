// YYTV player panels and actions.
(() => {
  const host = window.yytvPlayer;

  if (!host) throw new Error('短剧播放器桥接未加载');
  const toolbarSelector = '.player-controls-row :is(.player-controls-selection > button, .player-controls-volume > button, .player-controls-volume ~ button, .player-controls-options > button)[aria-label]';
  const toolbarHint = '.yytv-embedded-player ' + toolbarSelector;
  const windowFullscreenSelector = 'button:is([aria-label="窗口全屏"],[aria-label="退出窗口全屏"],[aria-label="Window fullscreen"],[aria-label="Exit window fullscreen"])';

  const icons = {
    episodes: 'M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1',
    favorite: 'M6 4h12v17l-6-4-6 4z',
    comments: 'M4 5h16v11H9l-5 4zm4 4h8m-8 3h6',
    danmaku: 'M3 5h18v14H3zM6 9h7m1 5h4',
    download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
    prefetch: 'M4 6h13v9H4zM8 18h12V9M9 9l4 1.5L9 12z',
    layout: 'M3 6h18v12H3zm9 0v12',
  };
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  document.head.append(make('style', '', `
    :root:not(.yytv-short-fullscreen, .yytv-short-feed) .yy-short-host-playback-info,
    body > .player-floating-host .yy-short-host-playback-info { display: none; }
    :root.yytv-short-feed:not(.yytv-short-fullscreen) .yy-short-host-playback-info {
      padding: 14px 16px; pointer-events: none;
    }
    :root.yytv-short-feed:not(.yytv-short-fullscreen) .yy-short-host-playback-info .player-now-title strong { font-size: clamp(14px, 3.5vw, 20px); }
    :root.yytv-short-feed:not(.yytv-short-fullscreen) .yy-short-host-playback-info .player-now-title > span { font-size: 13px; white-space: nowrap; }
    body > .player-floating-host > .player-stage:not(:hover):not(:has(:focus-visible)) .player-controls {
      opacity: 0 !important; visibility: hidden; pointer-events: none;
    }
    body > .player-floating-host > .player-stage:is(:hover, :has(:focus-visible)) .player-controls {
      opacity: 1 !important; visibility: visible;
    }
    body > .player-floating-host > .player-stage:is(:hover, :has(:focus-visible)) .player-controls-bar {
      pointer-events: auto;
    }
    body > .player-floating-host > .player-stage:hover,
    body > .player-floating-host > .player-stage:hover .player-video { cursor: auto; }
    body > .player-floating-host .player-controls-options,
    body > .player-floating-host .player-controls button:is([aria-label="全屏"],[aria-label="退出全屏"],[aria-label="Full screen"],[aria-label="Exit fullscreen"]),
    body > .player-floating-host .player-controls ${windowFullscreenSelector} { display: none !important; }
    body > .player-floating-host .yy-short-floating-volume { display: block; position: relative; }
    .yy-short-floating-volume summary {
      display: grid; place-items: center; width: 30px; height: 28px;
      border-radius: 5px; list-style: none; color: inherit; cursor: pointer;
    }
    .yy-short-floating-volume summary::-webkit-details-marker { display: none; }
    .yy-short-floating-volume summary:hover, .yy-short-floating-volume[open] summary { background: #ffffff24; }
    .yy-short-floating-volume summary svg { width: 16px; height: 16px; }
    .yy-short-volume-popover {
      position: absolute; z-index: 3; right: 0; bottom: calc(100% + 8px);
      padding: 9px 11px; border: 1px solid #ffffff32; border-radius: 6px; background: #191919;
    }
    body > .player-floating-host .yy-short-floating-volume input[type="range"] {
      display: block !important; width: 94px; margin: 0; accent-color: #168bff;
    }
    .player-controls:has(.yy-short-speed[open]) { opacity: 1 !important; visibility: visible !important; overflow: visible; }
    .player-controls:has(.yy-short-speed[open]) .player-controls-bar { pointer-events: auto; }
    .yy-short-speed { position: relative; flex: none; }
    .yy-short-speed summary {
      display: grid; place-items: center; min-width: 42px; min-height: 32px;
      padding: 0 5px; border-radius: 5px; list-style: none; cursor: pointer; color: inherit;
    }
    .yy-short-speed summary::-webkit-details-marker { display: none; }
    .yy-short-speed summary:hover, .yy-short-speed[open] summary { background: #ffffff24; }
    .yy-short-speed-list {
      position: absolute; z-index: 6; right: 0; bottom: calc(100% + 8px); width: 88px;
      max-height: min(340px, calc(100vh - 100px)); box-sizing: border-box; overflow-y: auto;
      padding: 4px; border: 1px solid #ffffff34; border-radius: 7px; background: #191919;
      color: #f4f4f4; scrollbar-width: thin; overscroll-behavior: contain;
    }
    .yy-short-speed-list button {
      display: flex; width: 100%; min-height: 34px; padding: 0 9px; justify-content: flex-end;
      white-space: nowrap; font-variant-numeric: tabular-nums;
    }
    .yy-short-speed-list button[aria-checked="true"] { color: #b1d9ff; background: #17436c; }
    .yy-short-speed :is(summary, button):focus-visible { outline: 2px solid #168bff; outline-offset: -2px; }
    ${toolbarHint} { position: relative; }
    ${toolbarHint}:not([aria-expanded="true"]):is(:hover, :focus-visible)::after {
      content: attr(aria-label) / ""; position: absolute; z-index: 2;
      inset: auto 0 calc(100% + 8px) auto; width: max-content; max-width: 160px;
      padding: 5px 8px; border: 1px solid #ffffff32; border-radius: 5px;
      background: #161616; color: #f4f4f4; font-size: 12px; line-height: 1.35;
      white-space: normal; pointer-events: none;
    }
    .player-controls-menu:has(.yy-short-shortcuts, .yy-short-danmaku-size) {
      --bg-elevated: #191919; --bg-input: #262626; --text-primary: #f4f4f4;
      --text-secondary: #bdbdbd; --border: #ffffff24; --border-strong: #ffffff4a;
      width: min(328px, calc(100vw - 24px)); box-sizing: border-box;
      color-scheme: dark;
    }
    .player-controls-menu .yy-short-danmaku-size {
      display: grid; grid-template-columns: auto minmax(44px, 1fr) 40px; gap: 10px;
      min-height: 34px; margin-bottom: 6px;
    }
    .yy-short-danmaku-size input { width: 100%; margin: 0; accent-color: var(--accent); }
    .yy-short-danmaku-size > span:last-child { color: var(--text-secondary); text-align: right; font-variant-numeric: tabular-nums; }
    .yy-short-shortcuts { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border); }
    .yy-short-shortcuts strong { display: block; margin-bottom: 6px; font-size: 12px; }
    .yy-short-shortcuts ul {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 134px), 1fr));
      gap: 4px 12px; margin: 0; padding: 0; list-style: none;
    }
    .yy-short-shortcuts li {
      display: flex; align-items: center; justify-content: space-between; gap: 4px;
      min-height: 20px; color: var(--text-secondary); font-size: 11px; line-height: 1.25;
    }
    .yy-short-shortcuts kbd {
      padding: 2px 4px; border: 1px solid var(--border); border-radius: 4px;
      color: var(--text-primary); font: inherit; white-space: nowrap;
    }
  `));
  const controls = make('div', 'yy-short-overlay');
  const rail = make('div', 'yy-short-rail');
  rail.setAttribute('role', 'group');
  rail.setAttribute('aria-label', '短剧播放工具');
  const panel = make('section', 'yy-short-panel');
  panel.hidden = true;
  panel.setAttribute('aria-label', '播放器侧栏');
  panel.setAttribute('role', 'dialog');
  const status = make('div', 'yy-short-status');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const prefetchTip = make('div', 'yy-short-prefetch-tip');
  prefetchTip.setAttribute('role', 'status');
  prefetchTip.hidden = true;
  controls.append(rail, panel, status, prefetchTip);

  let state = null, context = null, contextRequest = null, section = '', stage = null;
  let mini = false, portrait = false, syncQueued = false, newestEpisodesFirst = false;
  const completedEpisodes = new Set();
  let lastIndex = 0, panelVersion = 0;
  let seasonList = null, upcomingSeason = null, seasonRefreshTimer, seasonRefreshRequest = 0;
  let episodePicker = null, seasonWarmTimer, favoriteRevision = 0;
  const reservingSeasons = new Set();
  const toolbarTitles = new Map();
  let messageTimer;
  let prefetchTimer, prefetchRevision = 0, prefetch = null;
  const playedEpisodes = new Set();
  const promptedSeries = new Set();
  let lastAutoplay, desiredAutoplay;
  const show = message => {
    status.textContent = message;
    status.hidden = false;
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => { status.hidden = true; }, 3500);
  };

  const report = (result, message) => {
    if (!result?.success) throw new Error(result?.error || message);
    return result;
  };
  function button(key, label, run) {
    const node = make('button', '');
    node.type = 'button';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(svg.namespaceURI, 'path');
    line.setAttribute('d', icons[key]);
    svg.append(line);
    const caption = make('span', '', label);
    node.append(svg, caption);
    node.title = label;
    node.setAttribute('aria-label', label);
    node.addEventListener('click', () => Promise.resolve().then(run).catch(error => show(error.message || '操作暂时不可用')));
    return { node, caption };
  }
  function label(button, text) {
    button.caption.textContent = text;
    button.node.title = text;
    button.node.setAttribute('aria-label', text);
  }
  function setPressed(button, pressed) {
    const value = String(pressed);
    if (button.node.getAttribute('aria-pressed') !== value) button.node.setAttribute('aria-pressed', value);
  }

  async function getContext() {
    if (context) return context;
    const source = state?.id;
    if (!contextRequest) {
      const pending = host.command('context').then(value => {
        if (contextRequest === pending && source === state?.id && value) {
          context = value;
          for (const episode of value.completedEpisodes || []) completedEpisodes.add(episode);
        }
        return source === state?.id ? value : null;
      }).finally(() => { if (contextRequest === pending) contextRequest = null; });
      contextRequest = pending;
    }
    return contextRequest;
  }

  const currentIndex = () => Number(document.querySelector('.app-layout.player-focused .ep-current .ep-num')?.textContent) || state?.episode || 0;
  const danmakuControl = () => stage?.querySelector('.player-controls-danmaku .danmaku-icon-button[aria-pressed]');
  const episodeButton = button('episodes', '选集', () => switchPanel('episodes'));
  const favoriteButton = button('favorite', '收藏剧集', async () => {
    const result = await host.command('favorite');
    if (!result) throw new Error('暂时无法保存收藏');
    favoriteRevision++;
    setPressed(favoriteButton, result.favorite);
    show(`${result.favorite ? '已加入' : '已取消'}${result.cloud ? '账号收藏' : '本机收藏'}`);
  });
  const commentButton = button('comments', '评论', () => switchPanel('comments'));
  const danmakuButton = button('danmaku', '弹幕', () => {
    const control = danmakuControl();
    if (!control || control.disabled) throw new Error('当前分集弹幕暂不可用');
    control.click();
  });
  const downloadButton = button('download', '下载', () => switchPanel('download'));
  const prefetchButton = button('prefetch', '预缓存后续两集', async () => {
    if (!prefetch) return;
    const enabled = !prefetch.enabled;
    if (await refreshPrefetch(enabled)) {
      dismissPrefetchTip();
      show(enabled ? '已开启本剧预缓存' : '已关闭本剧预缓存');
    }
  });
  prefetchButton.node.disabled = true;
  rail.append(episodeButton.node, favoriteButton.node, commentButton.node, danmakuButton.node, prefetchButton.node, downloadButton.node);
  for (const control of rail.children) control.removeAttribute('title');

  async function refreshPrefetch(enabled, automatic = false) {
    const revision = ++prefetchRevision;
    const id = state?.id;
    prefetchButton.node.disabled = true;
    try {
      const value = await host.command('prefetch', { id, enabled, automatic });
      if (revision !== prefetchRevision || id !== state?.id) return false;
      if (!value) throw new Error('暂时无法读取预缓存设置');
      prefetch = value;
      window.yytvShortPrefetch = value;
      window.dispatchEvent(new Event('yytv-short-prefetch'));
      setPressed(prefetchButton, value.enabled);
      if (value.enabled) dismissPrefetchTip();
      return true;
    } finally {
      if (revision === prefetchRevision) prefetchButton.node.disabled = !prefetch;
    }
  }

  function dismissPrefetchTip() {
    clearTimeout(prefetchTimer);
    prefetchTip.hidden = true;
    prefetchTip.textContent = '';
  }

  document.addEventListener('timeupdate', event => {
    const id = state?.id;
    const video = event.target;
    if (!id || promptedSeries.has(id) || rail.hidden || !(video instanceof HTMLVideoElement)
        || !stage?.contains(video) || video.paused || video.seeking || video.currentTime < 1) return;
    const index = currentIndex();
    if (!index) return;
    playedEpisodes.add(index);
    if (playedEpisodes.size < 5 || prefetch?.enabled !== false || prefetch.override !== null || prefetchButton.node.disabled ||
        !context?.episodes.some(episode => episode.index > index && !episode.locked)) return;
    promptedSeries.add(id);
    void refreshPrefetch(true, true).then(updated => {
      if (!updated || !prefetch?.enabled || rail.hidden || !stage?.contains(video)) return;
      prefetchTip.textContent = '已自动开启本剧预缓存，可在右侧关闭。';
      prefetchTip.hidden = false;
      prefetchTimer = setTimeout(dismissPrefetchTip, 6000);
    }).catch(() => show('暂时无法开启本剧预缓存'));
  }, true);

  const orientationButton = button('layout', '切换竖屏', () => {
    portrait = !portrait;
    document.documentElement.dataset.yytvShortLayout = portrait ? 'portrait' : 'landscape';
    label(orientationButton, portrait ? '切换横屏' : '切换竖屏');
    setPressed(orientationButton, portrait);
  });
  orientationButton.node.className = 'yy-short-orientation';
  orientationButton.node.dataset.playerControl = 'true';
  orientationButton.caption.hidden = true;
  const isFullscreen = () => document.documentElement.classList.contains('yytv-short-fullscreen');
  const isWindowFullscreen = () => document.documentElement.classList.contains('yytv-short-window-fullscreen');
  const isSystemFullscreen = () => isFullscreen() && !isWindowFullscreen();
  function toggleFullscreen(enable = !isSystemFullscreen()) {
    return host.command('fullscreen', enable).then(result => { report(result, '暂时无法切换全屏'); });
  }
  host.onMini?.(value => {
    mini = value.enabled === true;
    document.documentElement.classList.toggle('yytv-short-mini', mini);
    closePanel();
    scheduleSync();
  });

  function closePanel() {
    const returnFocus = section === 'download' && panel.contains(document.activeElement);
    section = '';
    episodePicker = null;
    panelVersion++;
    clearTimeout(seasonRefreshTimer);
    panel.hidden = true;
    setPressed(downloadButton, false);
    setPressed(episodeButton, false);
    setPressed(commentButton, false);
    if (returnFocus && !rail.hidden) downloadButton.node.focus();
  }
  function switchPanel(next) {
    if (section === next) { closePanel(); return; }
    section = next;
    setPressed(episodeButton, next === 'episodes');
    setPressed(commentButton, next === 'comments');
    setPressed(downloadButton, next === 'download');
    void renderPanel();
  }
  function markEpisode() {
    if (!episodePicker) return;
    const playing = episodePicker.selectedId === state?.id;
    const activeIndex = playing ? currentIndex() : 0;
    const completions = playing ? completedEpisodes : episodePicker.completedEpisodes;
    for (const entry of episodePicker.grid.querySelectorAll('[data-index]')) {
      const index = Number(entry.dataset.index);
      const selected = playing && index === activeIndex;
      const completed = completions.has(index);
      if (selected) entry.setAttribute('aria-current', 'true');
      else entry.removeAttribute('aria-current');
      entry.toggleAttribute('data-completed', completed);
      if (completed) entry.setAttribute('aria-description', '已看完');
      else entry.removeAttribute('aria-description');
    }
  }
  async function renderPanel() {
    const version = ++panelVersion;
    episodePicker = null;
    clearTimeout(seasonRefreshTimer);
    panel.hidden = false;
    panel.classList.toggle('yy-short-download-panel', section === 'download');
    panel.setAttribute('aria-label', section === 'download' ? '下载短剧' : '播放器侧栏');
    if (section === 'download') panel.setAttribute('aria-modal', 'true');
    else panel.removeAttribute('aria-modal');
    const header = make('header', '');
    header.append(make('strong', '', section === 'episodes' ? '选集' : section === 'download' ? '下载短剧' : '本集评论'));
    const close = make('button', 'yy-short-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭播放器侧栏');
    close.onclick = closePanel;
    header.append(close);
    const body = make('div', 'yy-short-panel-body', '正在加载…');
    panel.replaceChildren(header, body);
    try {
      const data = await getContext();
      if (!data) throw new Error('暂时无法读取分集');
      if (version !== panelVersion) return;
      if (section === 'download') {
        renderDownloads(body, data.episodes);
      } else if (section === 'episodes') {
        renderEpisodePicker(body, data, version);
      } else {
        const episode = data.episodes.find(item => item.index === currentIndex());
        if (!episode?.vid) throw new Error('本集评论暂不可用');
        const result = report(await host.comments({ seriesId: state.id, episodeId: episode.vid }), '本集评论暂不可用');
        if (version !== panelVersion) return;
        body.replaceChildren();
        const comments = Array.isArray(result.items) ? result.items : [];
        if (!comments.length) body.append(make('p', '', '暂无可展示的评论'));
        for (const item of comments) if (typeof item.content === 'string') body.append(make('p', 'yy-short-comment', item.content));
      }
    } catch (error) {
      if (version === panelVersion) body.textContent = error.message;
    }
  }

  function renderEpisodePicker(body, initial, version) {
    const playingId = state?.id;
    const toolbar = make('div', 'yy-short-episode-toolbar');
    const seasons = make('div', 'yy-short-seasons');
    seasons.setAttribute('role', 'group');
    seasons.setAttribute('aria-label', '选择季度');
    const seasonStatus = make('div', 'yy-short-season-status');
    seasonStatus.setAttribute('role', 'status');
    seasonStatus.hidden = true;
    const spinner = make('span', 'yy-short-season-spinner');
    spinner.setAttribute('aria-hidden', 'true');
    const seasonMessage = make('span', '');
    seasonStatus.append(spinner, seasonMessage);
    const episodeScroll = make('div', 'yy-short-episode-scroll');
    const grid = make('div', 'yy-short-episodes');
    const sorting = make('div', 'yy-short-episode-sort');
    sorting.setAttribute('role', 'group');
    sorting.setAttribute('aria-label', '选集排序');
    const count = make('span', 'yy-short-episode-count');
    count.setAttribute('role', 'status');
    const directories = new Map([[playingId, Promise.resolve(initial)]]);
    let request = 0, entries = [], loading = false, switching = false;
    const picker = { selectedId: playingId, completedEpisodes: new Set(), grid, select: selectSeason, seasonStatus, seasonMessage };
    episodePicker = picker;

    const orderButtons = ['正序', '倒序'].map((label, index) => {
      const control = make('button', '', label);
      control.type = 'button';
      control.onclick = () => { newestEpisodesFirst = index === 1; showOrder(); };
      return control;
    });
    function showOrder() {
      orderButtons.forEach((control, index) => control.setAttribute('aria-pressed', String(newestEpisodesFirst === (index === 1))));
      grid.replaceChildren(...(newestEpisodesFirst ? entries.toReversed() : entries));
      episodeScroll.scrollTop = 0;
    }
    async function playEpisode(seriesId, index) {
      if (episodePicker !== picker || picker.selectedId !== seriesId || loading || switching) return;
      switching = true;
      try {
        const result = seriesId === state?.id ? await host.command('episode', index)
          : await host.command('season-episode', { seriesId, episode: index });
        report(result, '暂时无法切换分集');
      } catch (error) {
        if (episodePicker === picker) show(error.message);
      } finally { switching = false; }
    }
    function showDirectory(data, seriesId) {
      picker.completedEpisodes = new Set(data.completedEpisodes || []);
      entries = data.episodes.toSorted((a, b) => a.index - b.index).map(item => {
        const entry = make('button', '', String(item.index));
        entry.type = 'button';
        entry.dataset.index = String(item.index);
        entry.setAttribute('aria-label', '第 ' + item.index + ' 集');
        entry.disabled = item.locked;
        entry.onclick = () => void playEpisode(seriesId, item.index);
        return entry;
      });
      count.textContent = `共 ${entries.length} 集`;
      episodeScroll.replaceChildren(entries.length ? grid : make('p', 'yy-short-muted', '暂无分集'));
      showOrder();
      markEpisode();
    }
    async function selectSeason(seriesId) {
      if (episodePicker !== picker || (picker.selectedId === seriesId && directories.has(seriesId))) return;
      const selection = ++request;
      picker.selectedId = seriesId;
      renderSeasons(seasons);
      loading = true;
      count.textContent = '正在读取分集…';
      episodeScroll.replaceChildren();
      let pending = directories.get(seriesId);
      if (!pending) {
        pending = host.command('season-episodes', seriesId).then(data => {
          if (!Array.isArray(data?.episodes)) throw new Error('暂时无法读取分集');
          return data;
        }).catch(error => { directories.delete(seriesId); throw error; });
        directories.set(seriesId, pending);
      }
      try {
        const data = await pending;
        if (episodePicker === picker && selection === request) showDirectory(data, seriesId);
      } catch {
        if (episodePicker !== picker || selection !== request) return;
        count.textContent = '分集加载失败';
        const retry = make('button', '', '重试');
        retry.type = 'button';
        retry.onclick = () => void selectSeason(seriesId);
        episodeScroll.replaceChildren(retry);
      } finally {
        if (selection === request) loading = false;
      }
    }

    body.classList.add('yy-short-episode-picker');
    sorting.append(count, ...orderButtons);
    toolbar.append(seasons, seasonStatus, sorting);
    body.replaceChildren(toolbar, episodeScroll);
    renderSeasons(seasons);
    showDirectory(initial, playingId);
    void refreshSeasons(seasons, version);
  }
  function renderDownloads(body, episodes) {
    const initial = currentIndex();
    const selected = new Set(episodes.filter(row => !row.locked && row.index === initial).map(row => row.index));
    const modes = [
      ['selected', '下载指定选集'], ['season', '下载本季全部'], ['all', '下载所有季全部'],
    ];
    const picker = make('fieldset', 'yy-short-download-options');
    picker.setAttribute('aria-label', '下载范围');
    const grid = make('div', 'yy-short-episodes');
    grid.setAttribute('aria-label', '选择要下载的分集');
    const note = make('p', 'yy-short-muted', '仅下载可播放分集。已下载或排队的分集会跳过。');
    const error = make('p', 'yy-short-download-error');
    error.setAttribute('role', 'alert');
    const submit = make('button', 'yy-short-download-submit', '开始下载');
    submit.type = 'button';
    let scope = 'selected';
    for (const [value, caption] of modes) {
      const row = make('label', '');
      const radio = make('input', '');
      radio.type = 'radio';
      radio.name = 'yy-short-download-scope';
      radio.value = value;
      radio.checked = value === scope;
      radio.onchange = () => {
        scope = value;
        grid.hidden = scope !== 'selected';
        update();
      };
      row.append(radio, document.createTextNode(caption));
      picker.append(row);
    }
    for (const episode of episodes) {
      const entry = make('button', '', String(episode.index));
      entry.type = 'button';
      entry.disabled = episode.locked;
      entry.setAttribute('aria-label', '第 ' + episode.index + ' 集');
      entry.setAttribute('aria-pressed', String(selected.has(episode.index)));
      entry.onclick = () => {
        if (!selected.delete(episode.index)) selected.add(episode.index);
        entry.setAttribute('aria-pressed', String(selected.has(episode.index)));
        update();
      };
      grid.append(entry);
    }
    function update() {
      submit.disabled = scope === 'selected' && !selected.size;
      submit.textContent = scope === 'selected' && selected.size ? '开始下载（' + selected.size + ' 集）' : '开始下载';
    }
    submit.onclick = async () => {
      submit.disabled = picker.disabled = true;
      grid.inert = true;
      error.textContent = '';
      submit.textContent = '正在提交…';
      try {
        const result = report(await host.command('download', { scope, episodes: [...selected] }), '暂时无法提交下载');
        if (result.failed) {
          error.textContent = '已加入 ' + result.count + ' 集，另有 ' + result.failed + ' 季提交失败。可重试。';
          return;
        }
        if (section === 'download') closePanel();
        show(result.count ? '已加入 YYTV 下载管理 · ' + result.count + ' 集' : '可下载分集已在下载列表');
      } catch (failure) { error.textContent = failure.message; }
      finally { picker.disabled = grid.inert = false; update(); }
    };
    body.replaceChildren(picker, grid, note, error, submit);
    update();
    picker.querySelector(':checked')?.focus();
  }

  function renderSeasons(container) {
    const focusedId = container.contains(document.activeElement) ? document.activeElement.dataset.seasonId : '';
    const hadSeasons = container.childElementCount > 0;
    const scrollLeft = container.scrollLeft;
    const atEnd = scrollLeft > 0 && container.scrollWidth - container.clientWidth - scrollLeft <= 1;
    container.replaceChildren();
    const available = seasonList || [];
    const upcoming = upcomingSeason && !available.some(row => row.id === upcomingSeason.id) ? upcomingSeason : null;
    if (available.length >= 2 || upcoming) {
      for (const season of available) {
        const row = make('button', '', '第 ' + season.season + ' 季');
        row.type = 'button';
        row.dataset.seasonId = season.id;
        row.title = season.title;
        row.setAttribute('aria-pressed', String(season.id === episodePicker?.selectedId));
        if (season.id === state?.id) row.setAttribute('aria-current', 'true');
        row.onclick = () => void episodePicker?.select(season.id);
        container.append(row);
      }
    }
    if (upcoming) {
      const busy = reservingSeasons.has(upcoming.id);
      const label = { reserved: '已预约', online: '已上线', login: '登录后预约' }[upcoming.status] || '预约';
      const row = make('button', 'yy-short-season-reservation', `第 ${upcoming.season} 季 · ${busy ? '预约中…' : label}`);
      row.type = 'button';
      row.dataset.seasonId = upcoming.id;
      row.title = upcoming.title;
      row.disabled = busy || upcoming.status === 'reserved' || upcoming.status === 'online';
      row.setAttribute('aria-busy', String(busy));
      row.onclick = () => void reserveSeason(upcoming, container);
      container.append(row);
    }
    if (hadSeasons) container.scrollLeft = atEnd ? container.scrollWidth : scrollLeft;
    else revealCurrentSeason(container);
    if (focusedId) [...container.children].find(row => row.dataset.seasonId === focusedId)?.focus({ preventScroll: true });
  }

  function revealCurrentSeason(container) {
    const active = container.querySelector('[aria-pressed="true"]');
    if (!active || container.scrollWidth <= container.clientWidth) return;
    const edge = active.getBoundingClientRect().right - container.getBoundingClientRect().right;
    if (edge > 0) container.scrollLeft += edge + 4;
  }

  async function refreshSeasons(container, version) {
    clearTimeout(seasonRefreshTimer);
    const request = ++seasonRefreshRequest;
    const picker = episodePicker;
    const current = () => version === panelVersion && request === seasonRefreshRequest && container.isConnected;
    picker.seasonMessage.textContent = '正在查找其他季度…';
    const indicator = setTimeout(() => {
      if (current()) picker.seasonStatus.hidden = false;
    }, 250);
    try {
      const value = await host.command('seasons');
      if (!current()) return;
      if (Array.isArray(value?.rows) && value.rows.length) seasonList = value.rows;
      renderSeasons(container);
      picker.seasonMessage.textContent = '正在查找下一季预约…';
      const reservation = await host.command('season-reservation');
      if (!current()) return;
      upcomingSeason = reservation;
      renderSeasons(container);
    } catch {
      // Keep the last confirmed list during a transient network failure.
    } finally {
      clearTimeout(indicator);
      if (current()) {
        picker.seasonStatus.hidden = true;
        scheduleSeasonLaunchCheck(container, current);
      }
    }
  }

  function scheduleSeasonLaunchCheck(container, current) {
    if (!upcomingSeason?.refreshMs || upcomingSeason.status === 'login') return;
    seasonRefreshTimer = setTimeout(async () => {
      if (!current() || !upcomingSeason) return;
      const online = await host.command('check-season-launch', upcomingSeason.id).catch(() => false);
      if (!current()) return;
      if (online) await refreshSeasons(container, panelVersion);
      else scheduleSeasonLaunchCheck(container, current);
    }, upcomingSeason.refreshMs);
  }

  async function reserveSeason(candidate, container) {
    if (reservingSeasons.has(candidate.id)) return;
    reservingSeasons.add(candidate.id);
    renderSeasons(container);
    try {
      const result = await host.command('reserve-season', candidate.id);
      if (upcomingSeason?.id === candidate.id && ['reserved', 'already-reserved', 'online'].includes(result)) {
        upcomingSeason = { ...upcomingSeason, status: result === 'online' ? 'online' : 'reserved' };
      }
      if (result === 'unconfirmed') show('红果暂未确认预约，请稍后查看');
      if (result === 'unavailable' || !result) show('暂时无法预约，请重试');
    } catch (error) {
      show(error.message);
    } finally {
      reservingSeasons.delete(candidate.id);
      if (container.isConnected) renderSeasons(container);
    }
  }

  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    if (stage?.contains(event.target.closest(windowFullscreenSelector))) {
      event.preventDefault();
      event.stopPropagation();
      closePanel();
      void host.command('window-fullscreen', !isWindowFullscreen())
        .then(result => report(result, '暂时无法切换窗口全屏')).catch(error => show(error.message));
      return;
    }
    const retry = event.target.closest('.player-placeholder-actions .btn-primary');
    if (!stage?.contains(retry) || !/^(重试本集|retry (this )?episode)/i.test(retry.textContent.trim())) return;
    // Explicit retry requests playback even when media preparation failed before a video element could start.
    event.preventDefault();
    event.stopPropagation();
    retry.disabled = true;
    void host.command('retry', currentIndex()).then(result => report(result, '暂时无法重试本集'))
      .catch(error => show(error.message)).finally(() => { retry.disabled = false; });
  }, true);

  document.addEventListener('keydown', event => {
    if (event.target instanceof Element && event.target.closest('.yy-short-speed[open]')) return;
    if (event.key === 'Tab' && section === 'download' && !panel.hidden) {
      const focusable = [...panel.querySelectorAll('button:enabled, input:checked:enabled')].filter(node =>
        node.getClientRects().length && !node.closest('[inert]'));
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    } else if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closePanel();
    } else if (event.key === 'Escape' && isFullscreen()) {
      event.preventDefault();
      event.stopPropagation();
      void toggleFullscreen(false).catch(error => show(error.message));
    }
  }, true);
  document.addEventListener('fullscreenchange', scheduleSync);
  document.addEventListener('enterpictureinpicture', scheduleSync, true);
  document.addEventListener('leavepictureinpicture', scheduleSync, true);
  host.onTarget(next => {
    if (next.prefetchDefaultChanged) {
      if (state?.id) void refreshPrefetch().catch(() => {});
      return;
    }
    if (next.reservedTitle) {
      show(`已预约《${next.reservedTitle}》`);
      return;
    }
    if (next.seasonsChanged || next.reservationChanged || next.reservationAccountChanged) {
      if (section === 'episodes' && !panel.hidden) {
        const seasons = panel.querySelector('.yy-short-seasons');
        if (seasons) void refreshSeasons(seasons, panelVersion);
      }
      return;
    }
    if (next.stageCrop) {
      const { height, top, displayWidth, displayHeight, showPlaybackInfo } = next.stageCrop;
      const root = document.documentElement;
      const style = root.style;
      root.classList.toggle('yytv-short-feed', showPlaybackInfo === true);
      if (height) {
        style.setProperty('--yytv-stage-height', height + 'px');
        style.setProperty('--yytv-stage-crop', top + 'px');
      } else {
        style.removeProperty('--yytv-stage-height');
        style.removeProperty('--yytv-stage-crop');
      }
      if (displayWidth && displayHeight) {
        style.setProperty('--yytv-display-width', displayWidth + 'px');
        style.setProperty('--yytv-display-height', displayHeight + 'px');
      } else {
        style.removeProperty('--yytv-display-width');
        style.removeProperty('--yytv-display-height');
      }
      return;
    }
    if (typeof next.autoplay === 'boolean') desiredAutoplay = next.autoplay;
    if (next.episode === undefined && typeof next.autoplay === 'boolean') { scheduleSync(); return; }
    if (Array.isArray(next.completedEpisodes)) {
      if (state?.id === next.id) {
        completedEpisodes.clear();
        next.completedEpisodes.forEach(episode => completedEpisodes.add(episode));
        if (context) context.completedEpisodes = next.completedEpisodes;
        contextRequest = null;
        markEpisode();
      }
      return;
    }
    if (next.completedEpisode) {
      if (state?.id === next.id) {
        completedEpisodes.add(next.completedEpisode);
        markEpisode();
      }
      return;
    }
    if (state?.id !== next.id) {
      state = next; context = null; contextRequest = null; seasonList = null; upcomingSeason = null;
      completedEpisodes.clear();
      lastIndex = 0;
      newestEpisodesFirst = false;
      playedEpisodes.clear();
      dismissPrefetchTip();
      prefetch = null;
      setPressed(prefetchButton, false);
      void refreshPrefetch().catch(() => {});
      if (section) void renderPanel();
      void getContext().catch(() => {});
      const revision = ++favoriteRevision;
      setPressed(favoriteButton, false);
      void host.command('favorite-state').then(value => {
        if (revision === favoriteRevision && typeof value === 'boolean') setPressed(favoriteButton, value);
      }).catch(() => {});
      clearTimeout(seasonWarmTimer);
      if (!next.recommendation && section !== 'episodes') {
        seasonWarmTimer = setTimeout(() => {
          if (state?.id === next.id && section !== 'episodes') void host.command('prepare-seasons', next.id).catch(() => {});
        }, 1000);
      }
    } else state = next;
    scheduleSync();
  });

  let scrollDelta = 0;
  let scrollFrame = 0;
  document.addEventListener('wheel', event => {
    if (!(event.target instanceof Element) || !stage?.contains(event.target) || !event.deltaY
        || mini || isFullscreen() || stage.classList.contains('player-window-fill') || event.ctrlKey
        || event.target.closest('.yy-short-panel, .player-controls-menu, .yy-short-speed-list, input, select')) return;
    event.preventDefault();
    scrollDelta += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1);
    if (!scrollFrame) scrollFrame = requestAnimationFrame(() => {
      const delta = scrollDelta;
      scrollDelta = scrollFrame = 0;
      void host.command('scroll', delta).catch(() => {});
    });
  }, { passive: false, capture: true });

  function scheduleSync() {
    if (syncQueued) return;
    syncQueued = true;
    requestAnimationFrame(() => {
      syncQueued = false;
      const nextStage = document.documentElement.classList.contains('yytv-embedded-player')
        ? document.querySelector('.main-content[data-page="player"]:not([hidden]) .player-stage') : null;
      if (nextStage !== stage) {
        if (stage?.requestFullscreen === toggleFullscreen) delete stage.requestFullscreen;
        for (const [control, title] of toolbarTitles) {
          if (!control.hasAttribute('title')) control.title = title;
        }
        toolbarTitles.clear();
        stage = nextStage;
        // Keep fullscreen button, double-click, and shortcut on the host window.
        if (stage) stage.requestFullscreen = toggleFullscreen;
      }
      if (!stage) { dismissPrefetchTip(); controls.remove(); orientationButton.node.remove(); return; }
      if (controls.parentElement !== stage) stage.append(controls);
      for (const control of toolbarTitles.keys()) if (!stage.contains(control)) toolbarTitles.delete(control);
      for (const control of stage.querySelectorAll(toolbarSelector)) {
        if (!control.hasAttribute('title')) continue;
        toolbarTitles.set(control, control.title);
        control.removeAttribute('title');
      }
      const auto = document.querySelector('.player-header button:is([title*="播完自动播放下一集"], [title^="Automatically play next episode" i])');
      if (auto?.hasAttribute('aria-pressed')) {
        const enabled = auto.getAttribute('aria-pressed') === 'true';
        if (desiredAutoplay !== undefined) {
          const desired = desiredAutoplay;
          desiredAutoplay = undefined;
          lastAutoplay = desired;
          if (enabled !== desired) auto.click();
        } else if (enabled !== lastAutoplay) {
          lastAutoplay = enabled;
          void host.command('autoplay-state', enabled).catch(() => {});
        }
      }
      const moreMenu = stage.querySelector('.player-controls-menu');
      for (const item of moreMenu?.querySelectorAll('button') || []) {
        if (/^(缓存后续 2 集|连播|看完自动删|Cache next 2 episodes|Autoplay|Delete after watching)\s*·/i.test(item.textContent.trim())) {
          item.classList.add('yy-short-redundant-control');
        }
      }
      for (const item of stage.querySelectorAll('.player-placeholder-actions button')) {
        if (/^(下载本集|Download this episode)$/i.test(item.textContent.trim())) item.classList.add('yy-short-redundant-control');
      }
      const timeLabel = stage.querySelector('.player-controls-row > .player-controls-time');
      if (timeLabel && orientationButton.node.nextElementSibling !== timeLabel) timeLabel.before(orientationButton.node);
      const fullscreen = isSystemFullscreen();
      const windowFullscreenButton = stage.querySelector(windowFullscreenSelector);
      if (windowFullscreenButton) {
        const english = /[a-z]/i.test(windowFullscreenButton.getAttribute('aria-label'));
        const active = isWindowFullscreen();
        const name = active ? (english ? 'Exit window fullscreen' : '退出窗口全屏') : (english ? 'Window fullscreen' : '窗口全屏');
        if (windowFullscreenButton.getAttribute('aria-label') !== name) windowFullscreenButton.setAttribute('aria-label', name);
        if (windowFullscreenButton.getAttribute('aria-pressed') !== String(active)) windowFullscreenButton.setAttribute('aria-pressed', String(active));
      }
      const fullscreenButton = stage.querySelector('.player-controls button:is([aria-label="全屏"], [aria-label="退出全屏"], [aria-label="Full screen"], [aria-label="Exit fullscreen"])');
      if (fullscreenButton) {
        const english = /[a-z]/i.test(fullscreenButton.getAttribute('aria-label'));
        const name = fullscreen ? (english ? 'Exit fullscreen' : '退出全屏') : (english ? 'Full screen' : '全屏');
        if (fullscreenButton.getAttribute('aria-label') !== name) fullscreenButton.setAttribute('aria-label', name);
      }
      const hideRail = (moreMenu && !moreMenu.hidden) || mini || !!document.pictureInPictureElement || stage.classList.contains('system-pip');
      rail.hidden = hideRail;
      if (hideRail && !prefetchTip.hidden) dismissPrefetchTip();
      if (hideRail && section) closePanel();
      const index = currentIndex();
      if (index !== lastIndex) {
        lastIndex = index;
        if (section === 'comments') void renderPanel();
        else markEpisode();
      }
      const danmaku = danmakuControl();
      danmakuButton.node.disabled = !danmaku || danmaku.disabled;
      setPressed(danmakuButton, danmaku?.getAttribute('aria-pressed') === 'true');
      downloadButton.node.disabled = !index;
    });
  }
  new MutationObserver(records => {
    if (records.some(record => !controls.contains(record.target))) scheduleSync();
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-label', 'aria-pressed', 'disabled'] });
  scheduleSync();
})();
