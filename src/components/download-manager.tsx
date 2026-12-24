'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Drawer } from './drawer';
import { Icon } from './icon';
import { useToast } from './toast';
import { db, type DownloadTaskEntry } from '@/lib/db';
import {
  PauseResumeController,
  clearDownloadChunks,
  runDownloadJob,
  supportsChunkCache,
  type DownloadProgress,
} from '@/lib/m3u8-downloader';
import { loadDownloadSettings, saveDownloadSettings } from '@/lib/download-settings';
import { detectSavingCapability, pickSaveTarget, UserCancelledError, type SaveTarget } from '@/lib/download-saver';
import { Switch } from './settings-shared';
import { desktopMediaEnabled } from '@/lib/desktop-media';
import { useDesktopMedia } from './use-desktop-media';
import { useAppStore } from '@/lib/store';
import type { HongguoDownload, HongguoDownloadAction, HongguoDownloadPrefs, HongguoDownloadPrefsAction } from '@/lib/hongguo';

/**
 * 全局下载管理器（UI 采用本站 Drawer 模式）：
 * - 入口：header 下载图标 + 播放页「下载本集」（均派发 window 事件）；
 * - 并发：全局最多同时进行 3 个任务，其余排队（waiting）；
 * - 断点：已下载分片写入 Cache Storage（网络层断点）；
 *   保存目标（FS Access / 内存）活不过页面刷新，恢复时由用户点击「继续」重新选择。
 */

const MAX_CONCURRENT_DOWNLOADS = 3;

export function DownloadNav() {
  const active = useLiveQuery(() => db.downloads.filter(task => task.status === 'waiting' || task.status === 'downloading' || task.status === 'processing').count(), [], 0);
  const [shortDramaActive, setShortDramaActive] = useState(0);
  useEffect(() => {
    let mounted = true, pending = false;
    const refresh = () => {
      if (document.hidden || pending) return;
      const desktop = window.libreTVDesktop;
      if (!desktop) return;
      pending = true;
      void desktop.shortDramaDownloadActivity().then(count => {
        if (mounted) setShortDramaActive(count);
      }).catch(() => {}).finally(() => { pending = false; });
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { mounted = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  const count = active + shortDramaActive;
  const label = count ? `下载管理，${count} 项进行中或排队` : '下载管理';
  return <button type="button" className="download-nav" aria-label={label} data-tooltip={label}
    aria-haspopup="dialog" onClick={requestShowDownloadManager}>
    <Icon name="download" />
    {count > 0 && <span aria-hidden="true" className="download-nav-dot" />}
  </button>;
}
/** 进度落库节流间隔：整集动辄上千分片，逐片「写库 + 全量查询 + setState」会把长任务页面拖垮 */
const PROGRESS_PERSIST_INTERVAL_MS = 1000;
const ADD_TASK_EVENT = 'libretv:add-download';
const SHOW_MANAGER_EVENT = 'libretv:show-download-manager';

export interface AddDownloadPayload {
  sourceKey?: string;
  url: string;
  title: string;
  format?: 'TS' | 'MP4';
}

/** 运行中的任务句柄（不进持久化） */
interface RunningHandle {
  abort: AbortController;
  pause: PauseResumeController;
  finished: Promise<void>;
  phase: 'downloading' | 'processing';
}

export function DownloadManager({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const [tasks, setTasks] = useState<DownloadTaskEntry[]>([]);
  const [capability, setCapability] = useState<'fs-access' | 'memory'>('memory');
  const [chunkCache, setChunkCache] = useState(true);
  const [proxy, setProxy] = useState(false);
  const running = useRef(new Map<string, RunningHandle>());
  const targets = useRef(new Map<string, SaveTarget>());
  const choosingTarget = useRef(new Set<string>());

  const refresh = useCallback(() => {
    void db.downloads.orderBy('createdAt').reverse().toArray().then(setTasks);
  }, []);

  const updateEntry = useCallback(async (id: string, patch: Partial<DownloadTaskEntry>) => {
    await db.downloads.update(id, { ...patch, updatedAt: Date.now() });
    refresh();
  }, [refresh]);

  // 下载设置在挂载时读取：抽屉关闭时 header / 播放页也会派发入队事件，
  // 若只在打开抽屉时才读，关闭状态下加入的任务会漏掉用户的中转偏好
  useEffect(() => {
    setProxy(loadDownloadSettings().proxy);
  }, []);

  const startTask = useCallback((entry: DownloadTaskEntry, target: SaveTarget) => {
    const abort = new AbortController();
    const pause = new PauseResumeController();
    const handle: RunningHandle = { abort, pause, phase: 'downloading', finished: Promise.resolve() };
    running.current.set(entry.id, handle);
    handle.finished = (async () => {
      let lastPersistAt = 0;
      let progress: DownloadProgress | undefined;
      const onProgress = (p: DownloadProgress) => {
        const status: DownloadTaskEntry['status'] = p.status === 'done' ? 'completed' : pause.getPaused() ? 'paused' : p.status;
        if (p.status === 'downloading' || p.status === 'processing') handle.phase = p.status;
        progress = p;
        const patch = { finished: p.current, total: p.total, status, message: p.message };
        setTasks(prev => prev.map(task => task.id === entry.id ? { ...task, ...patch } : task));
        const now = Date.now();
        if (status === 'downloading' && now - lastPersistAt < PROGRESS_PERSIST_INTERVAL_MS) return;
        lastPersistAt = now;
        void db.downloads.update(entry.id, { ...patch, updatedAt: now }).catch(() => {});
      };
      try {
        await updateEntry(entry.id, { status: 'downloading', message: undefined });
        await runDownloadJob({ adFilter: useAppStore.getState().adFilter, source: entry.sourceKey, taskId: entry.id,
          url: entry.url, title: entry.title, format: entry.format, signal: abort.signal, pause, proxy, onProgress, target });
        if (abort.signal.aborted) return;
        await updateEntry(entry.id, { status: 'completed', message: undefined });
        void clearDownloadChunks(entry.id);
        toast(`《${entry.title}》下载完成`, 'success');
      } catch (error) {
        await target.abort().catch(() => {});
        if (abort.signal.aborted) return;
        const raw = error instanceof Error ? error.message : '请重试';
        const clean = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
        const message = progress?.status === 'processing' ? `合并或保存失败：${clean}` : clean;
        await updateEntry(entry.id, { status: 'error', message });
        toast(`《${entry.title}》下载失败：${message}`, 'error');
      } finally {
        running.current.delete(entry.id);
        scheduleNext();
      }
    })();
    // scheduleNext and startTask reference one another. The job starts after a database write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast, updateEntry, proxy]);

  const scheduleNext = useCallback(() => {
    void (async () => {
      if (running.current.size >= MAX_CONCURRENT_DOWNLOADS) return;
      const all = await db.downloads.orderBy('createdAt').toArray();
      for (const entry of all) {
        if (running.current.size >= MAX_CONCURRENT_DOWNLOADS) break;
        if (running.current.has(entry.id) || choosingTarget.current.has(entry.id)) continue;
        if (entry.status === 'downloading' || entry.status === 'processing' || entry.status === 'waiting' && !targets.current.has(entry.id)) {
          await updateEntry(entry.id, { status: 'paused', message: '保存位置已失效，点击继续重新选择' });
          continue;
        }
        const target = targets.current.get(entry.id);
        if (entry.status === 'waiting' && target) {
          targets.current.delete(entry.id);
          startTask(entry, target);
        }
      }
    })().catch(() => {});
  }, [startTask, updateEntry]);

  // —— 事件：新增任务（用户手势内触发，可安全弹文件选择器） ——
  // 监听器必须常驻：播放页「下载本集」在抽屉关闭时也会派发事件，
  // 若仅 isOpen 时注册，事件会凭空丢失——toast 提示了入队，实际什么都没发生
  useEffect(() => {
    const onAdd = (e: Event) => {
      if (!desktopMediaEnabled()) return;
      const detail = (e as CustomEvent<AddDownloadPayload>).detail;
      if (!detail?.url || !detail?.title) return;
      // 无 Cache Storage（HTTP 访问 / 老浏览器）时下载必然失败——分片无处暂存。
      // 在入队这一步就讲清楚，别让用户等到任务跑到一半才看到报错
      if (!supportsChunkCache()) {
        toast('当前环境不支持下载缓存（需通过 HTTPS 访问），无法下载', 'error');
        return;
      }
      void (async () => {
        const format = detail.format ?? 'MP4';
        const id = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const entry: DownloadTaskEntry = {
          sourceKey: detail.sourceKey,
          id,
          url: detail.url,
          title: detail.title,
          format,
          status: 'waiting',
          finished: 0,
          total: 0,
          errorNum: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        let target: SaveTarget | undefined;
        try {
          target = await pickSaveTarget(`${detail.title}.${format.toLowerCase()}`);
          targets.current.set(id, target);
          await db.downloads.put(entry);
        } catch (error) {
          targets.current.delete(id);
          await target?.abort().catch(() => {});
          toast(error instanceof UserCancelledError ? '已取消下载' : '无法打开下载保存位置，请重试', error instanceof UserCancelledError ? 'info' : 'error');
          return;
        }
        refresh();
        scheduleNext();
        toast(`《${detail.title}》已加入下载队列`, 'success');
      })();
    };

    window.addEventListener(ADD_TASK_EVENT, onAdd);
    return () => {
      window.removeEventListener(ADD_TASK_EVENT, onAdd);
    };
  }, [refresh, scheduleNext, toast]);

  // 抽屉打开时：刷新保存能力与任务列表，并启动排队中的任务
  useEffect(() => {
    if (!isOpen) return;
    setCapability(detectSavingCapability());
    setChunkCache(supportsChunkCache());
    // 顺带重读下载设置：多标签页下另一处改了开关也能同步过来
    setProxy(loadDownloadSettings().proxy);
    refresh();
    scheduleNext();
  }, [isOpen, refresh, scheduleNext]);

  const onToggleProxy = (next: boolean) => {
    // 以落库结果为准回写 state：存储不可用（隐私模式）时 UI 不能假装已保存
    setProxy(saveDownloadSettings({ proxy: next }).proxy);
    toast(
      next ? '已开启下载中转，新任务经服务器转发' : '已关闭下载中转，新任务直连源站',
      'info'
    );
  };

  const onPauseResume = async (entry: DownloadTaskEntry) => {
    const handle = running.current.get(entry.id);
    if (handle) {
      if (entry.status === 'downloading' || entry.status === 'processing') {
        handle.pause.pause();
        await updateEntry(entry.id, { status: 'paused' });
      } else if (entry.status === 'paused') {
        await updateEntry(entry.id, { status: handle.phase, message: undefined });
        handle.pause.resume();
      }
      return;
    }
    if (targets.current.has(entry.id) || choosingTarget.current.has(entry.id)) return;
    choosingTarget.current.add(entry.id);
    let target: SaveTarget | undefined;
    try {
      target = await pickSaveTarget(`${entry.title}.${entry.format.toLowerCase()}`);
      if (!await db.downloads.get(entry.id)) { await target.abort(); return; }
      targets.current.set(entry.id, target);
      await updateEntry(entry.id, { status: 'waiting', message: undefined });
    } catch (error) {
      targets.current.delete(entry.id);
      await target?.abort().catch(() => {});
      toast(error instanceof UserCancelledError ? '已取消' : '无法打开下载保存位置，请重试', error instanceof UserCancelledError ? 'info' : 'error');
    } finally {
      choosingTarget.current.delete(entry.id);
      scheduleNext();
    }
  };

  const onCancel = async (entry: DownloadTaskEntry) => {
    const handle = running.current.get(entry.id);
    handle?.abort.abort();
    handle?.pause.resume();
    const queued = targets.current.get(entry.id);
    targets.current.delete(entry.id);
    await db.downloads.delete(entry.id);
    await Promise.allSettled([handle?.finished, queued?.abort()]);
    await clearDownloadChunks(entry.id);
    refresh();
    // 终态（已完成/失败）删的是记录而非终止任务；文件已保存在用户选择的位置，不受影响
    toast(
      entry.status === 'completed' || entry.status === 'error'
        ? `《${entry.title}》已删除下载记录`
        : `《${entry.title}》已取消下载`,
      'info'
    );
  };

  const statusLabel: Record<DownloadTaskEntry['status'], string> = {
    waiting: '排队中',
    downloading: '下载中',
    processing: '正在合并与保存',
    paused: '已暂停',
    completed: '已完成',
    error: '失败',
  };

  return (
    <Drawer open={isOpen} onClose={onClose} title="下载管理" width="max-w-lg">
      <div className="space-y-3">
        {isOpen && desktopMediaEnabled() && <ShortDramaDownloads />}
        <div className="card p-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm text-content">经服务器中转下载</p>
            <p className="text-xs text-faint">
              直连被跨域 / 防盗链 / 混合内容拦下时开启：整集流量（含分片与密钥）经服务器转发，
              带宽由部署者承担。仅对之后开始的任务生效。
            </p>
          </div>
          <Switch checked={proxy} onChange={onToggleProxy} label="经服务器中转下载" />
        </div>
        <p className="text-xs text-faint">
          保存能力：{capability === 'fs-access' ? '磁盘直写（边下边存）' : '内存聚合（完成后浏览器下载）'}
          {chunkCache ? ' · 支持断点续传' : ' · 当前环境无断点缓存（需 HTTPS 访问）'} ·
          同时进行 {Math.min(running.current.size, MAX_CONCURRENT_DOWNLOADS)}/{MAX_CONCURRENT_DOWNLOADS} 个任务
        </p>
        {tasks.length === 0 && (
          <div className="py-10 text-center text-sm text-faint">
            暂无下载任务。在播放页点击「下载本集」开始。
          </div>
        )}
        {tasks.map((t) => (
          <div key={t.id} className="card p-3 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm text-content truncate">{t.title}</p>
                <p className="text-xs text-faint">
                  {t.format.toUpperCase()} · {statusLabel[t.status]}
                  {t.status === 'downloading' && t.total > 0 ? ` · ${t.finished}/${t.total} 分片` : ''}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {(t.status === 'downloading' || t.status === 'processing') && (
                  <button
                    type="button"
                    className="px-2 py-1 rounded bg-chip hover:bg-hover text-xs text-content transition-colors"
                    onClick={() => void onPauseResume(t)}
                  >
                    暂停
                  </button>
                )}
                {(t.status === 'paused' || t.status === 'waiting' || t.status === 'error') && (
                  <button
                    type="button"
                    className="px-2 py-1 rounded bg-chip hover:bg-hover text-xs text-content transition-colors"
                    onClick={() => void onPauseResume(t)}
                  >
                    继续
                  </button>
                )}
                <button
                  type="button"
                  aria-label="删除下载任务"
                  className="p-1.5 rounded bg-chip hover:bg-hover text-content transition-colors"
                  onClick={() => void onCancel(t)}
                >
                  <Icon name="close" className="w-4 h-4" />
                </button>
              </div>
            </div>
            {t.message && <p className={t.status === 'error' ? 'text-xs text-danger' : 'text-xs text-muted'}>{t.message}</p>}
            {(t.status === 'downloading' || t.status === 'processing' || t.status === 'paused' || t.status === 'completed') && t.total > 0 && (
              <div className="h-1.5 rounded-full bg-chip overflow-hidden">
                <div
                  className="h-full bg-accent transition-all"
                  style={{ width: `${t.total > 0 ? Math.min(100, Math.round((t.finished / t.total) * 100)) : 0}%` }}
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </Drawer>
  );
}

const shortDownloadStatus: Record<HongguoDownload['status'], string> = {
  pending: '排队中', downloading: '下载中', stopped: '已停止', failed: '失败', completed: '已完成',
};

function ShortDramaDownloadSettings() {
  const [prefs, setPrefs] = useState<HongguoDownloadPrefs>();
  const [format, setFormat] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void window.libreTVDesktop!.shortDramaDownloadPrefs().then(value => {
      if (active && value) { setPrefs(value); setFormat(value.nameFormat); }
    }).catch(() => {
      if (active) setError('暂时无法读取短剧下载设置。');
    });
    return () => { active = false; };
  }, []);

  const save = async (input: HongguoDownloadPrefsAction) => {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const next = await window.libreTVDesktop!.shortDramaDownloadPrefs(input);
      if (!next) return;
      setPrefs(next);
      if (input.action === 'save-name-format') setFormat(next.nameFormat);
      setMessage('已保存，对新下载生效。');
    } catch { setError('短剧下载设置暂未保存，请重试。'); }
    finally { setBusy(false); }
  };

  return <div className="mt-3 space-y-3">
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {!prefs ? !error && <p role="status" className="text-sm text-faint">正在读取短剧下载设置…</p> : <>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-content">下载目录</p>
          <p className="break-all text-xs text-faint">{prefs.root}/红果短剧</p>
        </div>
        <button type="button" className="btn-ghost btn-sm shrink-0" disabled={busy} onClick={() => void save({ action: 'choose-directory' })}>选择目录</button>
      </div>
      <form className="space-y-1" onSubmit={event => { event.preventDefault(); void save({ action: 'save-name-format', format }); }}>
        <label className="text-sm text-content" htmlFor="short-drama-name-format">文件命名模板</label>
        <div className="flex items-center gap-2">
          <input id="short-drama-name-format" className="input min-w-0 flex-1" value={format}
            aria-describedby="short-drama-name-format-help" disabled={busy} onChange={event => setFormat(event.currentTarget.value)} />
          <button type="submit" className="btn-ghost btn-sm shrink-0" disabled={busy || format === prefs.nameFormat}>保存</button>
        </div>
        <p className="text-xs text-faint" id="short-drama-name-format-help">可使用「剧名」「集数」「标题」，例如「剧名 集数」。</p>
      </form>
      {message && <p role="status" className="text-xs text-faint">{message}</p>}
    </>}
  </div>;
}

function ShortDramaDownloads() {
  const [tasks, setTasks] = useState<HongguoDownload[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!desktop?.shortDramaDownloads) return;
    let active = true, loading = false;
    const load = () => {
      if (loading || busy) return;
      loading = true;
      const token = ++request.current;
      void desktop.shortDramaDownloads().then(rows => {
        if (active && token === request.current) setTasks(rows);
      }).catch(() => {
        if (active && token === request.current) setError('暂时无法读取短剧下载任务。');
      }).finally(() => { loading = false; });
    };
    load();
    const timer = window.setInterval(load, 1200);
    return () => { active = false; window.clearInterval(timer); };
  }, [busy]);

  const run = async (action: HongguoDownloadAction, id: string) => {
    request.current++;
    setBusy(id);
    setError('');
    try { setTasks(await window.libreTVDesktop!.shortDramaDownloads(action, id)); }
    catch { setError('短剧下载操作未完成，请重试。'); }
    finally { setBusy(''); }
  };

  const merging = tasks.some(task => task.merge && !task.merge.error && !task.merge.filename);
  const groups = new Map<string, HongguoDownload[]>();
  for (const task of tasks) {
    const key = task.seriesId || task.id;
    const existing = groups.get(key);
    if (existing) existing.push(task);
    else groups.set(key, [task]);
  }
  return <section className="space-y-2" aria-label="短剧下载">
    <details className="card p-3" onToggle={event => setSettingsOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-semibold text-content">短剧下载设置</summary>
      {settingsOpen && <ShortDramaDownloadSettings />}
    </details>
    {!!tasks.length && <h3 className="text-sm font-semibold text-content">短剧下载</h3>}
    {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    {[...groups].map(([key, items]) => {
      const { seriesTitle, season, merge } = items[0];
      const downloading = items.some(task => task.status === 'pending' || task.status === 'downloading');
      const completed = [...new Set(items.flatMap(task => task.status === 'completed' && task.episode ? [task.episode] : []))].sort((a, b) => a - b);
      return <div key={key} className="card p-3 space-y-2">
        {seriesTitle && <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-content">{seriesTitle} · 第 {season} 季</h4>
            {completed.length >= 2 && <button type="button" className="btn-ghost btn-sm" disabled={!!busy || merging || downloading}
              title={downloading ? '请等待分集下载完成' : '按集数无损合并已下载分集，保留原文件'} onClick={() => void run('merge', key)}>合并为单个视频</button>}
          </div>
          {merge && (merge.error ? <p role="alert" className="text-xs text-danger">{merge.error}</p> : merge.filename
            ? <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => void run('reveal-merged', key)}>
                查看合并文件 · {merge.filename}</button>
            : <div role="status" className="text-xs text-muted">正在合并 · {merge.progress}%
                <progress className="w-full" max={100} value={merge.progress} aria-label="合并进度" /></div>)}
          <p className="text-xs text-faint">{completed.length ? `已下载集数：${completed.join('、')}` : '暂无已下载分集'}</p>
        </div>}
        {items.map(task => <div key={task.id} className="space-y-2 border-t border-line/50 pt-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-content truncate" title={task.title}>{task.episode ? `第 ${task.episode} 集` : task.title}</p>
                <p className="text-xs text-faint">MP4 · {shortDownloadStatus[task.status]}{task.status === 'downloading' ? ` · ${Math.round(task.progress)}%` : ''}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                {(task.status === 'pending' || task.status === 'downloading') && <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => void run('stop', task.id)}>停止</button>}
                {(task.status === 'failed' || task.status === 'stopped') && <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => void run('retry', task.id)}>重试</button>}
                {task.status === 'completed' && <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => void run('reveal', task.id)}>打开位置</button>}
              </div>
            </div>
            {task.status === 'failed' && task.error && <p className="text-xs text-faint">{task.error}</p>}
            {task.status === 'downloading' && <progress className="w-full" max={100} value={task.progress} aria-label="短剧下载进度" />}
        </div>)}
      </div>;
    })}
  </section>;
}

/** 播放页等处调用：把一集加入下载队列（必须在用户手势内调用） */
export function enqueueDownload(payload: AddDownloadPayload): void {
  if (!desktopMediaEnabled()) return;
  window.dispatchEvent(new CustomEvent(ADD_TASK_EVENT, { detail: payload }));
}

/** header 等处调用：打开下载管理器 */
export function requestShowDownloadManager(): void {
  if (!desktopMediaEnabled()) return;
  window.dispatchEvent(new CustomEvent(SHOW_MANAGER_EVENT));
}

/** 全局挂载点：根布局渲染一次，监听打开事件 */
export function GlobalDownloadManager() {
  const enabled = useDesktopMedia();
  return enabled ? <DesktopDownloadManagerHost /> : null;
}

function DesktopDownloadManagerHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onShow = () => setOpen(true);
    window.addEventListener(SHOW_MANAGER_EVENT, onShow);
    return () => window.removeEventListener(SHOW_MANAGER_EVENT, onShow);
  }, []);
  return <DownloadManager isOpen={open} onClose={() => setOpen(false)} />;
}

