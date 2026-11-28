'use client';
import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { libraryDB } from '@/lib/books/storage';
import { cacheSettings, clearLibraryCache, libraryCacheGroups, setLibraryCache } from '@/lib/books/local-cache';
import { cancelLibraryDownload, initializeLibraryDownloads, removeLibraryDownload, startLibraryDownload } from '@/lib/books/downloads';
import { isComicBook } from '@/lib/books/comics';
import type { BookChapter, BookContentType, LibraryBook } from '@/lib/books/types';
import { formatCacheBytes } from '@/lib/video-cache-groups';
import { BookCover } from './book-card';
import { Drawer } from '../drawer';
import { Icon } from '../icon';
import { ToggleRow } from '../settings-shared';
import { useDesktopMedia } from '../use-desktop-media';
import { useToast } from '../toast';

type MediaView = 'text' | 'comic' | 'downloads';
export function openLibraryMedia(view: MediaView) { window.dispatchEvent(new CustomEvent('yytv:library-media', { detail: view })); }
export function LibraryMediaControls() {
  const desktop = useDesktopMedia();
  return desktop ? <DesktopLibraryMediaControls /> : null;
}

function DesktopLibraryMediaControls() {
  const totals = useLiveQuery(async () => {
    const [text, comic] = await Promise.all([libraryCacheGroups('text'), libraryCacheGroups('comic')]);
    return { text: text.reduce((n, row) => n + row.bytes, 0), comic: comic.reduce((n, row) => n + row.bytes, 0) };
  }, []);
  const active = useLiveQuery(() => libraryDB.downloads.where('status').anyOf(['queued', 'running']).count(), [], 0);
  const downloadLabel = active ? `图书馆下载管理 · ${active} 项进行中或排队` : '图书馆下载管理';
  return <>
    {([['text', '书籍缓存'], ['comic', '漫画缓存']] as const).map(([kind, title]) => {
      const amount = totals ? formatCacheBytes(totals[kind]) : '…';
      const label = `${title} · ${totals ? amount : '正在统计'}`;
      return <button key={kind} type="button" aria-label={label} aria-haspopup="dialog" data-tooltip={label} onClick={() => openLibraryMedia(kind)}>
        <Icon name="database" /><span>{title}</span><small>{amount}</small>
      </button>;
    })}
    <button type="button" aria-label={downloadLabel} aria-haspopup="dialog" data-tooltip={downloadLabel} onClick={() => openLibraryMedia('downloads')}>
      <Icon name="download" /><span>下载管理</span>
      {active > 0 && <span className="download-nav-dot" aria-hidden="true" />}
    </button>
  </>;
}
export function LibraryDownloadButton({ book, chapters, className = 'btn-ghost' }: { book: LibraryBook; chapters: BookChapter[]; className?: string }) {
  const desktop = useDesktopMedia(); if (!desktop) return null;
  return <button className={className} disabled={!chapters.length} title="下载到本地" onClick={() => window.dispatchEvent(new CustomEvent('yytv:library-download', { detail: { book, chapters } }))}><Icon name="download" /><span>下载</span></button>;
}
export function LibraryMediaManager() {
  const [view, setView] = useState<MediaView | null>(null), [request, setRequest] = useState<{ book: LibraryBook; chapters: BookChapter[] } | null>(null);
  const { toast } = useToast();
  useEffect(() => {
    if (!window.libreTVDesktop) return;
    void initializeLibraryDownloads().catch(() => toast('下载记录读取失败，请稍后重试', 'error'));
    const open = (e: Event) => { const value = (e as CustomEvent).detail; if (['text', 'comic', 'downloads'].includes(value)) { setRequest(null); setView(value); } };
    const download = (e: Event) => { const value = (e as CustomEvent).detail; if (value?.book?.id && Array.isArray(value.chapters)) { setView(null); setRequest(value); } };
    window.addEventListener('yytv:library-media', open); window.addEventListener('yytv:library-download', download);
    return () => { window.removeEventListener('yytv:library-media', open); window.removeEventListener('yytv:library-download', download); };
  }, [toast]);
  return <>{view && <Drawer open onClose={() => setView(null)} title="图书馆本地管理" width="max-w-[860px]" className="library-media-drawer"><nav className="book-section-tabs" aria-label="本地管理分页">{([['text', '书籍缓存'], ['comic', '漫画缓存'], ['downloads', '下载管理']] as const).map(([key, label]) => <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}</nav>{view === 'downloads' ? <DownloadList /> : <LibraryCachePanel key={view} kind={view} />}</Drawer>}{request && <DownloadSelection book={request.book} chapters={request.chapters} onClose={() => setRequest(null)} onStarted={() => { setRequest(null); setView('downloads'); }} />}</>;
}
function LibraryCachePanel({ kind }: { kind: BookContentType }) {
  const [selected, setSelected] = useState<Set<string>>(new Set()), [busy, setBusy] = useState(false), [error, setError] = useState(''), [query, setQuery] = useState('');
  const groups = useLiveQuery(() => libraryCacheGroups(kind), [kind]);
  const settings = useLiveQuery(() => cacheSettings(kind), [kind]);
  const bytes = groups?.reduce((n, g) => n + g.bytes, 0) || 0, label = kind === 'comic' ? '漫画' : '书籍';
  const visible = (groups || []).filter(g => g.name.includes(query.trim()) || g.author.includes(query.trim()));
  const run = async (operation: () => Promise<unknown>) => { setBusy(true); setError(''); try { await operation(); setSelected(new Set()); } catch { setError('缓存操作未完成，请重试'); } finally { setBusy(false); } };
  return <section aria-label={`${label}缓存`} className="library-cache-panel"><h3>已占用 {formatCacheBytes(bytes)}</h3><ToggleRow label={`开启本地${label}缓存`} description="阅读时自动缓存已读取的内容，超出容量时优先移除最久未使用的缓存。" checked={settings?.enabled ?? true} onChange={enabled => void run(() => setLibraryCache(kind, { enabled }))} /><label className="library-cache-limit">容量上限<select className="input" aria-label={`${label}缓存容量`} value={settings?.maxBytes || (kind === 'comic' ? 1024 : 100) * 1024 * 1024} disabled={busy} onChange={e => void run(() => setLibraryCache(kind, { maxBytes: Number(e.target.value) }))}>{[100, 500, 1024, 2048, 5120].map(n => <option key={n} value={n * 1024 * 1024}>{n < 1024 ? `${n} MiB` : `${n / 1024} GiB`}</option>)}</select></label><p className="book-muted">缓存保留至手动清理或容量淘汰。清理不影响书架、书单、阅读进度和已下载文件。</p><div className="library-media-toolbar"><input className="input" type="search" aria-label={`搜索${label}缓存`} placeholder="搜索作品或作者" value={query} onChange={e => setQuery(e.target.value)} /><button className="btn-ghost" disabled={busy || !visible.length} onClick={() => setSelected(new Set(visible.map(g => g.key)))}>全选当前</button><button className="btn-ghost" disabled={busy || !selected.size} onClick={() => void run(() => clearLibraryCache(kind, [...selected]))}>清理所选 ({selected.size})</button><button className="btn-ghost" disabled={busy || !groups?.length} onClick={() => void run(() => clearLibraryCache(kind))}>清空{label}缓存</button></div>{error && <p role="alert" className="book-error">{error}</p>}{groups === undefined ? <p role="status">正在统计…</p> : !visible.length ? <p className="book-empty">暂无{label}缓存</p> : <ul className="library-media-list">{visible.map(g => <li key={g.key}><label><input type="checkbox" aria-label={`选择 ${g.name}`} checked={selected.has(g.key)} disabled={busy} onChange={e => setSelected(before => { const next = new Set(before); if (e.target.checked) next.add(g.key); else next.delete(g.key); return next; })} /><span className="library-cache-cover"><BookCover book={g} /></span><span><strong>{g.name}</strong><small>{[g.author, g.sourceName].filter(Boolean).join(' · ')}</small><small>{g.chapters} {kind === 'comic' ? '话' : '章'}{g.images > 0 && ` · ${g.images} 张图片`}</small></span><b>{formatCacheBytes(g.bytes)}</b></label></li>)}</ul>}</section>;
}
function DownloadSelection({ book, chapters, onClose, onStarted }: { book: LibraryBook; chapters: BookChapter[]; onClose: () => void; onStarted: () => void }) {
  const [start, setStart] = useState(1), [end, setEnd] = useState(chapters.length), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const valid = Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start && end <= chapters.length;
  const download = async () => { setBusy(true); setError(''); try { if (await startLibraryDownload(book, chapters.slice(start - 1, end))) onStarted(); } catch (e) { setError(e instanceof Error ? e.message : '无法开始下载'); } finally { setBusy(false); } };
  return <Drawer open title="下载到本地" onClose={() => { if (!busy) onClose(); }} closeOnOverlay={!busy} width="max-w-[600px]" className="library-media-drawer"><h2>{book.name}</h2><p className="book-muted">{book.author} · {book.sourceName}</p><p>{isComicBook(book) ? '下载为 CBZ 漫画文件，保留章节和图片顺序。' : '下载为 UTF-8 TXT 文件，包含书名、作者及章节正文。'}</p><div className="library-download-range"><label>起始章节<input className="input" type="number" min={1} max={chapters.length} value={start} onChange={e => setStart(Number(e.target.value))} /></label><label>结束章节<input className="input" type="number" min={start} max={chapters.length} value={end} onChange={e => setEnd(Number(e.target.value))} /></label></div><p className="book-muted">{valid ? `${chapters[start - 1].title} — ${chapters[end - 1].title} · 共 ${end - start + 1} 章` : '请选择有效范围'}</p><p className="book-muted">选择保存位置后开始。可切换页面继续下载；退出 App 会中断任务，下次可重新下载。来源要求登录或验证时，请先在书源管理完成。</p>{error && <p role="alert" className="book-error">{error}</p>}<button className="btn-primary" disabled={busy || !valid} onClick={() => void download()}>{busy ? '正在准备…' : '选择位置并下载'}</button></Drawer>;
}
function DownloadList() {
  const [kind, setKind] = useState<BookContentType>('text'), [error, setError] = useState(''), [busy, setBusy] = useState('');
  const rows = useLiveQuery(() => libraryDB.downloads.orderBy('updatedAt').reverse().toArray(), []);
  const labels = { queued: '等待下载', running: '正在下载', completed: '已完成', cancelled: '已取消', failed: '下载失败', interrupted: '已中断' };
  const run = async (id: string, operation: () => Promise<unknown>) => { setBusy(id); setError(''); try { await operation(); } catch (e) { setError(e instanceof Error ? e.message : '操作失败'); } finally { setBusy(''); } };
  const visible = rows?.filter(r => isComicBook(r.book) === (kind === 'comic'));
  return <section aria-label="下载任务"><nav className="book-section-tabs" aria-label="下载类型"><button aria-pressed={kind === 'text'} onClick={() => setKind('text')}>书籍 TXT</button><button aria-pressed={kind === 'comic'} onClick={() => setKind('comic')}>漫画 CBZ</button></nav><p className="book-muted">下载文件保存在你选择的位置，不随缓存清理删除。“移除记录”只移除任务记录。</p>{error && <p role="alert" className="book-error">{error}</p>}{!rows ? <p role="status">正在读取…</p> : !visible?.length ? <p className="book-empty">暂无下载任务，请从作品详情或阅读窗口选择下载</p> : <ul className="library-media-list">{visible.map(row => <li key={row.id}><div className="library-download-copy"><strong>{row.book.name}</strong><span>{labels[row.status]} · {row.done}/{row.chapters.length} 章{row.pages > 0 && ` · ${row.pages} 页`} · {formatCacheBytes(row.bytes)}</span>{row.status === 'running' && <><progress aria-label={`${row.book.name} 下载进度`} value={row.done} max={row.chapters.length} /><small>{row.current}</small></>}{row.error && <small className="book-error">{row.error}</small>}</div><div className="book-inline-actions">{row.status === 'running' || row.status === 'queued' ? <button className="btn-ghost" disabled={!!busy} onClick={() => void run(row.id, () => cancelLibraryDownload(row.id))}>取消</button> : <>{row.receipt && <button className="btn-ghost" disabled={!!busy} onClick={() => void run(row.id, () => window.libreTVDesktop!.librarySaveReveal(row.receipt!))}>在 Finder 显示</button>}{row.status !== 'completed' && <button className="btn-ghost" disabled={!!busy} onClick={() => void run(row.id, () => startLibraryDownload(row.book, row.chapters, row.id))}>重新下载</button>}<button className="btn-ghost" disabled={!!busy} onClick={() => void run(row.id, () => removeLibraryDownload(row))}>移除记录</button></>}</div></li>)}</ul>}</section>;
}
