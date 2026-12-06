'use client';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icon';
import { useFocusTrap } from './use-focus-trap';
import { ToggleRow } from './settings-shared';
import { useAppStore } from '@/lib/store';
import { PLAYBACK_RATES } from '@/lib/playback-rate';
import type { AudioNormalizationStatus } from '@/lib/audio-normalization';

export function PlayerRateMenu({ rate, onRate, onClose, target }: { rate: number; onRate: (rate: number) => void; onClose: () => void; target: HTMLElement }) {
  const ref = useRef<HTMLDivElement>(null), id = useId();
  const [position, setPosition] = useState({ left: 12, bottom: 72 });
  useFocusTrap(true, ref);
  useEffect(() => {
    const menu = ref.current, selected = menu?.querySelector<HTMLButtonElement>('[aria-checked=true]');
    if (!menu || !selected) return;
    selected.focus({ preventScroll: true });
    menu.scrollTop = Math.max(0, selected.offsetTop + selected.offsetHeight - menu.clientHeight + 8);
  }, [rate]);
  useLayoutEffect(() => {
    const place = () => {
      const root = target.getBoundingClientRect(), anchor = target.querySelector('.art-control-rate')?.getBoundingClientRect();
      if (anchor) setPosition({ left: Math.max(8, Math.min(anchor.left - root.left, root.width - 248)), bottom: root.bottom - anchor.top + 10 });
    };
    place();
    const observer = new ResizeObserver(place); observer.observe(target);
    return () => observer.disconnect();
  }, [target]);
  return <div className="player-rate-backdrop" onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }} onPointerDown={event => event.stopPropagation()}>
    <div ref={ref} className="player-rate-menu" role="dialog" aria-modal="true" aria-labelledby={id} data-player-shortcut-guard style={position} onKeyDown={event => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }}>
      <h2 id={id}>播放速度</h2>
      <div role="radiogroup" aria-label="播放速度">{PLAYBACK_RATES.map(value => <button type="button" role="radio" aria-checked={rate === value} key={value} onClick={() => onRate(value)}><span>{value}×{value === 1 && <small>正常</small>}</span>{rate === value && <Icon name="check" />}</button>)}</div>
    </div>
  </div>;
}

export function PlayerSidePanel({ title, onClose, children, guardKeys = false }: { title: string; onClose: () => void; children: ReactNode; guardKeys?: boolean }) {
  const ref = useRef<HTMLElement>(null), id = useId();
  useFocusTrap(true, ref);
  return <div className="player-sheet-backdrop" onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }} onPointerDown={event => event.stopPropagation()}>
    <section ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} className="player-side-panel" data-player-shortcut-guard={guardKeys || undefined}>
      <header className="player-panel-heading"><h2 id={id}>{title}</h2><button type="button" onClick={onClose} aria-label={`关闭${title}`}><Icon name="close" /></button></header>
      <div className="player-panel-body">{children}</div>
    </section>
  </div>;
}

export function PlayerEpisodeList({ count, current, labels, reversed, onReverse, onPick, error, loading }: { count: number; current: number; labels?: string[]; reversed: boolean; onReverse: () => void; onPick: (index: number) => void; error?: boolean; loading?: boolean }) {
  const [query, setQuery] = useState('');
  const ordered = Array.from({ length: count }, (_, i) => reversed ? count - 1 - i : i);
  const filtered = ordered.filter(i => !query.trim() || `${i + 1} ${labels?.[i] || ''}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="player-episode-summary"><span>{count ? `共 ${count} 集 · 正在播放 ${labels?.[current] || `第 ${current + 1} 集`}` : loading ? '正在加载选集…' : error ? '选集加载失败，可尝试换源' : '暂无可用选集'}</span>{count > 1 && <button type="button" onClick={onReverse} aria-label={reversed ? '切换为正序排列' : '切换为倒序排列'}><Icon name="arrowDown" className={reversed ? 'rotate-180' : ''} />{reversed ? '正序' : '倒序'}</button>}</div>
    {count > 40 && <input className="input player-episode-search" aria-label="搜索集数或名称" placeholder="搜索集数或名称" value={query} onChange={e => setQuery(e.target.value)} />}
    <div className="player-episode-grid">{filtered.map(index => <Episode key={index} label={labels?.[index] || `第 ${index + 1} 集`} active={index === current} onClick={() => onPick(index)} />)}</div>
    {!!count && !filtered.length && <p className="player-empty">没有匹配的集数</p>}
  </>;
}
function Episode({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  // Scroll the list, never the page/video, when an active item is outside its scroller.
  useEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    const frame = requestAnimationFrame(() => {
      const scroller = element.closest('.player-panel-body, .watch-sidebar-body');
      if (!scroller) return;
      const item = element.getBoundingClientRect(), box = scroller.getBoundingClientRect();
      if (item.bottom > box.bottom || item.top < box.top) scroller.scrollTop += item.top - box.top - 90;
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);
  return <button ref={ref} type="button" className="player-episode" aria-current={active ? 'true' : undefined} title={label} onClick={onClick}>{active && <span className="episode-playing" aria-hidden>▶</span>}<span>{label}</span></button>;
}

export function PlayerPreferences({ aspect, automatic, onAspect, onAutomatic, onMark, markedCount, audioStatus }: { aspect: string; automatic: boolean; onAspect: (value: string) => void; onAutomatic: (enabled: boolean) => void; onMark: () => void; markedCount: number; audioStatus: AudioNormalizationStatus }) {
  const store = useAppStore();
  return <div className="player-preferences">
    <section><h3>画面比例</h3><div className="player-choice-grid aspect-choices" role="group" aria-label="画面比例">{[{ value: 'default', label: '原始比例' }, { value: '16:9', label: '16:9' }, { value: '4:3', label: '4:3' }].map(value => <button type="button" key={value.value} aria-pressed={aspect === value.value} onClick={() => onAspect(value.value)}>{value.label}</button>)}</div></section>
    <PlayerAudioPreferences status={audioStatus} />
    <section><h3>播放偏好</h3><ToggleRow label="自动优选与故障换源" description="优先选择可用画质和连接较好的来源，异常时自动切换" checked={automatic} onChange={onAutomatic} /><ToggleRow label="自动连播" description="播放结束后继续下一集" checked={store.autoplayNext} onChange={value => store.updateSettings({ autoplayNext: value })} /><ToggleRow label="广告切片过滤" description="自动识别可确认的广告，异常时恢复原始视频" checked={store.adFilter} onChange={value => store.updateSettings({ adFilter: value })} /><ToggleRow label="自动跳过已标记片段" description="按本剧记录的片头、片尾和中段标记跳过" checked={store.autoSkipSegments} onChange={value => store.updateSettings({ autoSkipSegments: value })} /></section>
    <button type="button" className="player-mark-action" onClick={onMark}><Icon name="edit" /><span>管理跳过标记<small>{markedCount ? `本剧已记录 ${markedCount} 段` : '记录本剧的片头、片尾或中段'}</small></span><span aria-hidden>›</span></button>
    <p className="player-keyboard-help">空格 播放 / 暂停 · ← → 快进退<br />F 全屏 · Alt + ← → 上下集<br />Enter 操作按钮 · Esc 关闭面板</p>
  </div>;
}

function PlayerAudioPreferences({ status }: { status: AudioNormalizationStatus }) {
  const id = useId(), settings = useAppStore(state => state.audioNormalization);
  const update = (patch: Partial<typeof settings>) => useAppStore.getState().updateSettings({ audioNormalization: { ...settings, ...patch } });
  const message = !settings.enabled ? '仅影响本播放器，不改变系统音量。'
    : status.state === 'unavailable' ? status.reason
    : status.state === 'waiting' ? '已启用，播放并取消静音后自动估算。'
    : status.state === 'active' ? status.reason || (status.protected ? '整集补偿已锁定 · 正在压低突发高声' : '整集补偿已锁定 · 高声保护已开启')
    : `正在估算整集响度 · ${status.sampledSeconds || 0} / 30 秒有效声音`;
  return <section className="player-audio-preferences" aria-labelledby={`${id}-heading`}>
    <h3 id={`${id}-heading`}>声音</h3>
    <ToggleRow label="启用局部音量均衡" description="先估算整集响度，再固定补偿，不单独放大轻声片段。" checked={settings.enabled} onChange={enabled => update({ enabled })} />
    <fieldset disabled={!settings.enabled} className="player-audio-sliders">
      <legend className="sr-only">音量均衡参数</legend>
      <label htmlFor={`${id}-target`}>目标响度<output htmlFor={`${id}-target`}>{settings.targetLufs} LUFS</output></label>
      <input id={`${id}-target`} type="range" min={-30} max={-12} step={1} value={settings.targetLufs} aria-valuetext={`${settings.targetLufs} LUFS`} onChange={event => update({ targetLufs: Number(event.target.value) })} />
      <div className="player-audio-range-hint"><span>较轻 −30</span><span>较响 −12</span></div>
      <label htmlFor={`${id}-strength`}>均衡强度<output htmlFor={`${id}-strength`}>{settings.strength}%</output></label>
      <input id={`${id}-strength`} type="range" min={0} max={100} step={5} value={settings.strength} aria-valuetext={`${settings.strength}%`} onChange={event => update({ strength: Number(event.target.value) })} />
      <p>控制整集固定补偿幅度。突发高声只压低，安静片段不追涨。</p>
    </fieldset>
    <p className="player-audio-status" data-audio-state={settings.enabled ? status.state : 'off'}>{message}</p>
  </section>;
}
