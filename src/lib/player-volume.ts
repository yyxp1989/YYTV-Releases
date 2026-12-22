import type Artplayer from 'artplayer';

export function mountPlayerVolume(art: Artplayer, showHint: (message: string) => void) {
  const control = document.createElement('div');
  control.className = 'player-volume';
  control.innerHTML = `
    <button type="button" class="player-control-button" aria-expanded="false" aria-controls="player-volume-panel"></button>
    <div class="player-volume-panel" id="player-volume-panel" role="group" aria-label="音量控制" hidden>
      <button type="button" class="player-control-button"></button>
      <input type="range" aria-label="音量" min="0" max="100" step="1">
    </div>`;
  const trigger = control.querySelector('button')!;
  const panel = control.querySelector<HTMLDivElement>('.player-volume-panel')!;
  const mute = panel.querySelector('button')!;
  const level = panel.querySelector('input')!;
  const volumeIcon = art.icons.volume.cloneNode(true) as HTMLElement;
  const mutedIcon = art.icons.volumeClose.cloneNode(true) as HTMLElement;
  volumeIcon.style.removeProperty('display');
  mutedIcon.style.removeProperty('display');
  const events = new AbortController();
  const options = { signal: events.signal };

  const sync = () => {
    const silent = art.muted || art.volume === 0;
    trigger.replaceChildren(silent ? mutedIcon : volumeIcon);
    trigger.title = silent ? '取消静音' : '音量';
    trigger.setAttribute('aria-label', trigger.title);
    mute.textContent = silent ? '取消静音' : '静音';
    level.value = String(silent ? 0 : Math.round(art.volume * 100));
    level.setAttribute('aria-valuetext', level.value + '%');
  };
  const enableSound = () => {
    if (art.volume === 0) art.volume = 0.8;
    art.muted = false;
    sync();
  };
  const setOpen = (open: boolean) => {
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) art.controls.show = true;
  };

  trigger.addEventListener('click', () => {
    if (art.muted || art.volume === 0) {
      enableSound();
      setOpen(true);
    } else setOpen(panel.hidden);
  }, options);
  mute.addEventListener('click', () => {
    if (art.muted || art.volume === 0) enableSound();
    else art.muted = true;
  }, options);
  level.addEventListener('input', () => {
    const requested = Number(level.value) / 100;
    art.volume = requested;
    art.muted = requested === 0;
    if (requested > 0 && Math.abs(art.volume - requested) > 0.01) showHint('请使用设备音量键调节');
    sync();
  }, options);
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !event.composedPath().includes(control)) setOpen(false);
  }, options);
  control.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return;
    event.stopPropagation();
    setOpen(false);
    trigger.focus();
  }, options);

  art.controls.remove('volume');
  art.controls.add({ name: 'sound', position: 'left', index: 20, html: control });
  art.on('video:volumechange', sync);
  sync();
  return () => {
    events.abort();
    art.off('video:volumechange', sync);
  };
}
