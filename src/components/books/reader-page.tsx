'use client';
import { readBookToc, readComicPages, readText } from '@/lib/books/local-cache';
import { LibraryDownloadButton, openLibraryMedia } from './library-media-manager';
import { useDesktopMedia } from '../use-desktop-media';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { libraryDB, saveBookProgress, saveLibraryBook, journalBookProgress, recoverBookProgress, sameBookLocation, switchBookSource } from '@/lib/books/storage';
import { attachCatalogVersion } from '@/lib/books/catalog-model';
import { findCatalogVersions } from '@/lib/books/catalog-lookup';
import { bookApi, mapBookSources } from '@/lib/books/client';
import { mergeBooks } from '@/lib/books/sources';
import { activeBookSources } from '@/lib/books/source-groups';
import { preferredBookSources } from '@/lib/books/source-health';
import { DEFAULT_READER_PREFERENCES, type BookSource, type BookChapter, type SavedBook, type BookProgress, type ReaderPreferences, type LibraryBook } from '@/lib/books/types';
import { BookShelfButton } from './book-shelf-button';
import { ComicSurface } from './comic-surface';
import { isComicBook, isComicSource } from '@/lib/books/comics';
import { ReaderSurface, type ReaderSurfaceHandle } from './reader-surface';
import type { ReadingPosition } from '@/lib/books/reading-layout';
import { registerUpdateSaver } from '@/lib/app-update';
import { Icon } from '../icon';
import { Drawer } from '../drawer';
import { useToast } from '../toast';

type Panel = 'toc' | 'settings' | 'sources' | null;
interface SourceChoice { controller: AbortController; expected: SavedBook; target: LibraryBook; source: BookSource; chapters: BookChapter[] }
export function ReaderPage() {
  const desktopMedia = useDesktopMedia();
  const params = useSearchParams(), router = useRouter(), { toast } = useToast(), id = params.get('id') || '';
  const fromParam = params.get('from') || '/library', from = /^\/library(?:\?|$)/.test(fromParam) ? fromParam : '/library';
  const [book, setBook] = useState<SavedBook | null>(null), [source, setSource] = useState<BookSource | null>(null), [chapters, setChapters] = useState<BookChapter[]>([]), [index, setIndex] = useState(0), [error, setError] = useState(''), [loading, setLoading] = useState(true), [loadKey, setLoadKey] = useState(0);
  const [panel, setPanel] = useState<Panel>(null), [tocQuery, setTocQuery] = useState(''), [tocCount, setTocCount] = useState(150), [prefs, setPrefs] = useState<ReaderPreferences>(DEFAULT_READER_PREFERENCES), [immersive, setImmersive] = useState(false), [percent, setPercent] = useState(0), [pages, setPages] = useState({ page: 0, count: 1 }), [preferencesReady, setPreferencesReady] = useState(false);
  const [alternatives, setAlternatives] = useState<LibraryBook[]>([]), [finding, setFinding] = useState(false), [sourceError, setSourceError] = useState('');
  const [sourceChoice, setSourceChoice] = useState<SourceChoice | null>(null);
  const switcher = useRef<AbortController | null>(null), readerId = useRef(id);
  readerId.current = id;
  const cancelSwitch = useCallback(() => { switcher.current?.abort(); switcher.current = null; setSourceChoice(null); setFinding(false); }, []);
  const surfaceRef = useRef<ReaderSurfaceHandle>(null), restore = useRef<ReadingPosition>({ offset: 0 }), changingChapter = useRef(false), saving = useRef<Promise<void>>(Promise.resolve()), saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null), progressRef = useRef<{ book: LibraryBook; progress: BookProgress } | null>(null), finder = useRef<AbortController | null>(null);
  const bookFlags = useLiveQuery(() => libraryDB.books.get(id).then(b => (b?.followed ? 1 : 0) | (b?.onShelf ? 2 : 0)), [id], 0);
  const followed = !!(bookFlags & 1), onShelf = !!(bookFlags & 2);
  const save = useCallback(async () => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const current = progressRef.current;
    if (current) { const snapshot = { ...current, progress: { ...current.progress } }; saving.current = saving.current.catch(() => {}).then(() => saveBookProgress(snapshot.book, snapshot.progress)); }
    await saving.current;
  }, []);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(''); setChapters([]); setSourceChoice(null); setFinding(false);
    void (async () => {
      await save();
      controller.signal.throwIfAborted(); progressRef.current = null;
      const record = await libraryDB.books.get(id); if (!record) throw new Error('未找到书籍记录，请返回图书馆重新打开');
      const saved = { ...record, progress: recoverBookProgress(record) };
      const selected = await libraryDB.sources.get(saved.sourceId); if (!selected) { setBook(saved); throw new Error('原书源已移除，请通过换源选择其他来源，或在图书馆重新导入'); }
      const rows = await readBookToc(selected, saved, controller.signal);
      if (controller.signal.aborted) return;
      let position = saved.progress ? rows.findIndex(c => c.url === saved.progress!.chapterUrl) : 0;
      if (position < 0 && saved.progress) position = rows.findIndex(c => c.title.replace(/\s/g, '') === saved.progress!.chapterTitle.replace(/\s/g, ''));
      const current = position >= 0 ? position : 0;
      if (position < 0) { setPanel('toc'); toast('原章节已变化，请从目录选择阅读位置', 'info'); }
      restore.current = { offset: position >= 0 ? saved.progress?.offset || 0 : 0, characterOffset: position >= 0 ? saved.progress?.characterOffset : undefined, pageIndex: position >= 0 ? saved.progress?.pageIndex : undefined, pageOffset: position >= 0 ? saved.progress?.pageOffset : undefined };
      setBook(saved); setSource(selected); setChapters(rows); setIndex(Math.max(0, current)); setTocCount(Math.max(150, current + 50));
    })().catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '目录加载失败'); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); switcher.current?.abort(); switcher.current = null; };
  }, [id, loadKey, save, toast]);
  useEffect(() => { void libraryDB.preferences.get('reader').then(row => { if (row) setPrefs({ ...row.value, mode: row.value.mode || 'scroll' }); }).catch(() => {}).finally(() => setPreferencesReady(true)); }, []);
  const chapter = chapters[index], comic = !!book && isComicBook(book);
  const content = useQuery({ queryKey: ['book-content', source?.id, chapter?.url], enabled: !!source && !!chapter && !!book && !loading && !comic,
    queryFn: async ({ signal }) => {
      return readText(source!, book!, chapter!, signal);
    }, staleTime: Infinity, retry: 0 });
  const imagePages = useQuery({ queryKey: ['comic-pages', source, book?.id, book?.bookUrl, chapter?.url], enabled: comic && !!source && !!chapter && !loading,
    queryFn: ({ signal }) => readComicPages(source!, book!, chapter!, signal), staleTime: 5 * 60 * 1000, retry: false });
  const fetching = comic ? imagePages.isFetching : content.isFetching;
  const readingError = comic ? imagePages.error : content.error;
  const hasContent = comic ? !!imagePages.data?.length : !!content.data;
  useEffect(() => {
    const stop = registerUpdateSaver(save);
    const hide = () => { if (document.visibilityState === 'hidden') void save().catch(() => {}); };
    const leaving = () => { switcher.current?.abort(); finder.current?.abort(); const current = progressRef.current; if (current) { try { journalBookProgress(current.book, current.progress); } catch {} } void save().catch(() => {}); };
    document.addEventListener('visibilitychange', hide); window.addEventListener('pagehide', leaving);
    return () => { stop(); document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', leaving); void save().catch(() => {}); finder.current?.abort(); switcher.current?.abort(); switcher.current = null; };
  }, [save]);
  useEffect(() => { if (!fetching) changingChapter.current = false; }, [index, fetching]);
  const changeChapter = useCallback(async (next: number, end = false) => {
    if (next === index) { setPanel(null); return; }
    if (next < 0 || next >= chapters.length || fetching || changingChapter.current) return;
    changingChapter.current = true;
    try { await save(); restore.current = { offset: end ? 1 : 0 }; setIndex(next); setPanel(null); setTocCount(v => Math.max(v, next + 50)); }
    catch { changingChapter.current = false; toast('阅读进度保存失败，暂未切换章节', 'error'); }
  }, [chapters.length, index, fetching, save, toast]);
  const leave = async () => { cancelSwitch(); finder.current?.abort(); try { await save(); router.push(from, { scroll: false }); } catch { toast('阅读进度保存失败，请重试', 'error'); } };
  const paged = comic ? prefs.comicMode !== 'scroll' : prefs.mode === 'paged';
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (panel || e.altKey || e.ctrlKey || e.metaKey || (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,button,[contenteditable="true"]'))) return;
      if (e.key === 'Escape') { setImmersive(false); return; }
      if (!surfaceRef.current || window.getSelection()?.isCollapsed === false) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (e.shiftKey) return;
        e.preventDefault(); const direction = (e.key === 'ArrowLeft' ? -1 : 1) * (comic && prefs.comicDirection === 'rtl' ? -1 : 1) as -1 | 1;
        if (paged) surfaceRef.current.turn(direction); else void changeChapter(index + direction);
      } else if (['PageUp', 'PageDown', ' ', ...(paged ? ['ArrowUp', 'ArrowDown'] : [])].includes(e.key)) {
        e.preventDefault(); const direction = e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === ' ' && e.shiftKey ? -1 : 1;
        if (paged) surfaceRef.current.turn(direction); else surfaceRef.current.screen(direction);
      } else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); surfaceRef.current.edge(e.key === 'End'); }
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, [panel, index, changeChapter, paged, comic, prefs.comicDirection]);
  const updatePrefs = (patch: Partial<ReaderPreferences>) => { const next = { ...prefs, ...patch }; setPrefs(next); void libraryDB.preferences.put({ id: 'reader', value: next }).catch(() => toast('阅读设置保存失败', 'error')); };
  const onPosition = useCallback((position: ReadingPosition) => {
    if (!book || !chapter) return;
    progressRef.current = { book, progress: { chapterUrl: chapter.url, chapterTitle: chapter.title, chapterIndex: chapter.index, ...position, updatedAt: Date.now() } };
    setPercent(Math.round(position.offset * 100));
    try { journalBookProgress(book, progressRef.current.progress); } catch { /* IndexedDB still runs. */ }
    if (!saveTimer.current) saveTimer.current = setTimeout(() => { void save().catch(() => toast('阅读进度保存失败', 'error')); }, 800);
  }, [book, chapter, save, toast]);
  const onPages = useCallback((page: number, count: number) => setPages(old => old.page === page && old.count === count ? old : { page, count }), []);
  const onBoundary = useCallback((direction: -1 | 1) => { void changeChapter(index + direction, direction < 0); }, [changeChapter, index]);
  const onNextChapter = useCallback(() => { void changeChapter(index + 1); }, [changeChapter, index]);
  const findSources = async () => {
    if (!book || finding) return;
    cancelSwitch();
    finder.current?.abort(); const controller = new AbortController(); finder.current = controller;
    setFinding(true); setSourceError(''); setAlternatives([]);
    try {
      const [storedSources, groups] = await Promise.all([libraryDB.sources.toArray(), libraryDB.sourceGroups.toArray()]);
      const all = preferredBookSources(activeBookSources(storedSources, groups).filter(s => s.id !== book.sourceId && isComicSource(s) === isComicBook(book))).slice(0, 24);
      if (book.catalog) {
        const data = await findCatalogVersions(book, all, AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]));
        setAlternatives(data.versions.filter(v => v.verified).map(v => v.book));
        if (data.errors) setSourceError(`${data.errors} 个书源暂未完成查询`);
        else if (data.versions.length && !data.versions.some(v => v.verified)) setSourceError('其他来源的出版版本尚未核验，当前阅读来源保留。');
      } else {
        const data = await mapBookSources(all, s => bookApi<LibraryBook[]>(s, 'search', { keyword: book.name, page: 1 }, controller.signal), controller.signal);
        setAlternatives(mergeBooks(data.result.flat()).filter(b => b.id === book.id));
        if (data.errors.length) setSourceError(`${data.errors.length} 个书源暂未完成查询`);
      }
    } catch (e) { if (!controller.signal.aborted) setSourceError(e instanceof Error ? e.message : '换源搜索失败'); } finally { if (!controller.signal.aborted) setFinding(false); }
  };
  const applySource = async (choice: SourceChoice, target: BookChapter) => {
    const { controller } = choice;
    if (controller.signal.aborted || switcher.current !== controller || readerId.current !== choice.expected.id) return;
    const updated = await switchBookSource(choice.expected, choice.target, { chapterUrl: target.url, chapterTitle: target.title, chapterIndex: target.index, offset: 0, updatedAt: Date.now() }, controller.signal);
    if (controller.signal.aborted || switcher.current !== controller || readerId.current !== choice.expected.id) return;
    progressRef.current = null; restore.current = { offset: 0 };
    const next = Math.max(0, choice.chapters.findIndex(chapter => chapter.url === target.url));
    switcher.current = null; setSourceChoice(null); setFinding(false);
    setBook(updated); setSource(choice.source); setChapters(choice.chapters); setIndex(next); setError(''); setPanel(null); setTocCount(Math.max(150, next + 50));
    toast('已切换书源并保留确认的阅读位置', 'success');
  };
  const chooseSourceChapter = async (choice: SourceChoice, target: BookChapter) => {
    if (finding) return;
    setFinding(true);
    try {
      await save();
      const current = await libraryDB.books.get(choice.expected.id);
      if (!current || !sameBookLocation(current, choice.expected)) throw new Error('阅读来源已变化，请重新打开书籍');
      await applySource({ ...choice, expected: current }, target);
    }
    catch (error) { if (!choice.controller.signal.aborted && switcher.current === choice.controller) toast(error instanceof Error ? error.message : '换源保存失败', 'error'); }
    finally { if (switcher.current === choice.controller && !choice.controller.signal.aborted) setFinding(false); }
  };
  const switchSource = async (target: LibraryBook) => {
    if (!book || finding) return;
    switcher.current?.abort(); const controller = new AbortController(); switcher.current = controller;
    setFinding(true); setSourceError('');
    try {
      await save(); controller.signal.throwIfAborted();
      const expected = await libraryDB.books.get(book.id);
      if (!expected || !sameBookLocation(expected, book)) throw new Error('阅读来源已变化，请重新打开书籍');
      const selected = await libraryDB.sources.get(target.sourceId); if (!selected) throw new Error('书源已被移除');
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
      const detailed = await bookApi<LibraryBook>(selected, 'detail', { book: target }, signal);
      const rows = await bookApi<BookChapter[]>(selected, 'chapters', { book: detailed }, signal);
      if (controller.signal.aborted || switcher.current !== controller || readerId.current !== expected.id) return;
      if (!rows.length) throw new Error('新书源没有可用章节，已保留原阅读位置');
      const choice: SourceChoice = { controller, expected, target: book.catalog ? attachCatalogVersion(book, detailed) : { ...detailed, id: book.id }, source: selected, chapters: rows };
      const current = (chapter?.title || expected.progress?.chapterTitle)?.replace(/\s/g, ''), matched = current ? rows.find(c => c.title.replace(/\s/g, '') === current) : undefined;
      if (matched || !expected.progress) await applySource(choice, matched || rows[0]);
      else { setSourceChoice(choice); setTocQuery(''); setTocCount(150); }
    } catch (e) { if (!controller.signal.aborted && switcher.current === controller) setSourceError(e instanceof Error ? e.message : '换源失败'); }
    finally { if (!controller.signal.aborted && switcher.current === controller) setFinding(false); }
  };
  const chapterResults = chapters.filter(c => !tocQuery || c.title.includes(tocQuery));
  const style = { '--reader-font-size': `${prefs.fontSize}px`, '--reader-line-height': prefs.lineHeight, '--reader-width': `${prefs.width}px`, '--reader-font': prefs.font === 'serif' ? '"Songti SC", "Noto Serif CJK SC", SimSun, serif' : '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif' } as CSSProperties;
  return <div className={`book-reader reader-theme-${prefs.theme} ${immersive ? 'is-immersive' : ''} ${desktopMedia ? 'mac-reader' : ''}`} data-reading-mode={paged ? 'paged' : 'scroll'} style={style}>
    <header className="reader-topbar"><button className="reader-action" onClick={() => void leave()} aria-label="返回图书馆" title="返回图书馆"><Icon name="chevronLeft" /><span>图书馆</span></button><div className="reader-book-title"><strong>{book?.name || '阅读'}</strong><span>{book?.author}</span></div><nav aria-label="阅读工具">{book && <LibraryDownloadButton book={book} chapters={chapters} className="reader-action" />}{desktopMedia && <button className="reader-action" title="缓存与下载管理" onClick={() => openLibraryMedia(comic ? 'comic' : 'text')}><Icon name="database" /></button>}<button className="reader-action reader-mode-toggle" aria-label={`切换为${paged ? '滚动' : '翻页'}阅读`} title={`切换为${paged ? '滚动' : '翻页'}阅读`} onClick={() => updatePrefs(comic ? { comicMode: paged ? 'scroll' : 'single' } : { mode: paged ? 'scroll' : 'paged' })}><span>{paged ? '翻页' : '滚动'}</span><Icon name="chevronDown" /></button><button className="reader-action" onClick={() => { cancelSwitch(); finder.current?.abort(); setPanel('toc'); }} aria-label="章节目录" title="章节目录"><Icon name="list" /><span>目录</span></button><button className="reader-action" onClick={() => { setPanel('sources'); void findSources(); }} aria-label="切换书源" title="切换书源"><Icon name="refresh" /><span>换源</span></button>{book && <BookShelfButton book={book} onShelf={onShelf} className="reader-action" />}<button className="reader-action" disabled={!book} onClick={() => book && void saveLibraryBook(book, { followed: !followed }).catch(() => toast('关注保存失败', 'error'))} title={followed ? '取消关注' : '关注书籍'}><Icon name={followed ? 'check' : 'bookmark'} /><span>{followed ? '已关注' : '关注'}</span></button><button className="reader-action" onClick={() => { cancelSwitch(); finder.current?.abort(); setPanel('settings'); }} aria-label="阅读设置" title="阅读设置"><Icon name="font" /><span>设置</span></button><button className="reader-action" aria-label={immersive ? '退出沉浸阅读' : '沉浸阅读'} aria-pressed={immersive} onClick={() => setImmersive(v => !v)} title={immersive ? '退出沉浸阅读' : '沉浸阅读'}><Icon name="expand" /></button></nav></header>
    {immersive && <button className="reader-exit-immersive" onClick={() => setImmersive(false)}>显示工具栏</button>}
    {loading || !preferencesReady || fetching && !hasContent ? <div className="reader-scroll"><div className="reader-state" role="status"><Icon name="book" /><p>{loading ? '正在打开目录…' : comic ? '正在加载漫画…' : '正在加载正文…'}</p></div></div> : error || readingError ? <div className="reader-scroll"><div className="reader-state" role="alert"><h2>暂时无法阅读</h2><p>{error || readingError?.message}</p><div className="book-inline-actions"><button className="btn-primary" onClick={() => { if (error) setLoadKey(v => v + 1); else if (comic) void imagePages.refetch(); else void content.refetch(); }}>重新加载</button><button className="btn-ghost" onClick={() => { setPanel('sources'); void findSources(); }}>切换书源</button><Link className="btn-ghost" href={from}>返回图书馆</Link></div></div></div> : comic && imagePages.data && source && book && chapter ? <ComicSurface key={`${source.id}:${chapter.url}`} ref={surfaceRef} images={imagePages.data} source={source} book={book} chapter={chapter} preferences={prefs} initialPosition={restore.current} blocked={!!panel} onPosition={onPosition} onPages={onPages} onBoundary={onBoundary} /> : content.data && chapter ? <ReaderSurface key={`${source?.id}:${chapter.url}`} ref={surfaceRef} content={content.data} title={chapter.title} subtitle={`${book?.name} · 第 ${index + 1} / ${chapters.length} 章`} preferences={prefs} initialPosition={restore.current} blocked={!!panel} hasNextChapter={index < chapters.length - 1} onPosition={onPosition} onPages={onPages} onBoundary={onBoundary} onNextChapter={onNextChapter} /> : <div className="reader-scroll" />}
    <footer className="reader-bottom-bar"><button className="reader-action" disabled={!chapter || fetching || index === 0 && (!paged || pages.page === 0)} onClick={() => paged ? surfaceRef.current?.turn(-1) : void changeChapter(index - 1)}><Icon name="chevronLeft" />{paged ? '上一页' : '上一章'}</button><div><span>{chapter?.title || '正在准备阅读'}</span><small aria-label="阅读进度">{paged || comic ? `第 ${pages.page + 1} / ${pages.count} 页 · ` : ''}本章 {percent}%{source ? ` · ${source.bookSourceName}` : ''}</small></div><button className="reader-action" disabled={!chapter || fetching || index >= chapters.length - 1 && (!paged || pages.page >= pages.count - 1)} onClick={() => paged ? surfaceRef.current?.turn(1) : void changeChapter(index + 1)}>{paged ? '下一页' : '下一章'}<Icon name="chevronRight" /></button></footer>
    <Drawer open={panel === 'toc'} onClose={() => { cancelSwitch(); setPanel(null); }} title="章节目录" width="max-w-[450px]" className="reader-drawer"><input className="input w-full" placeholder="搜索章节…" aria-label="搜索章节目录" value={tocQuery} onChange={e => { setTocQuery(e.target.value); setTocCount(150); }} /><p className="book-muted">{`当前目录共 ${chapters.length} ${comic ? '话' : '章'}`}</p><div className="reader-toc">{chapterResults.slice(0, tocCount).map(c => <button key={c.url} className={index === c.index ? 'is-current' : ''} aria-current={index === c.index ? 'location' : undefined} onClick={() => void changeChapter(c.index)}>{c.title}</button>)}</div>{chapterResults.length > tocCount && <button className="btn-ghost" onClick={() => setTocCount(v => v + 200)}>显示更多章节</button>}</Drawer>
    <Drawer open={panel === 'settings'} onClose={() => setPanel(null)} title="阅读设置" width="max-w-[380px]" className="reader-drawer"><div className="reader-settings">{comic ? <><h3>漫画阅读模式</h3><div className="reader-mode-options" role="group" aria-label="漫画阅读模式">{([['single', '单页'], ['double', '双页'], ['scroll', '条漫']] as const).map(([comicMode, label]) => <button key={comicMode} aria-pressed={(prefs.comicMode || 'single') === comicMode} onClick={() => updatePrefs({ comicMode })}>{label}</button>)}</div><h3>阅读方向</h3><div className="reader-mode-options" role="group" aria-label="漫画阅读方向">{([['ltr', '从左到右'], ['rtl', '从右到左']] as const).map(([comicDirection, label]) => <button key={comicDirection} aria-pressed={(prefs.comicDirection || 'ltr') === comicDirection} onClick={() => updatePrefs({ comicDirection })}>{label}</button>)}</div><label>图片缩放 <strong>{prefs.comicZoom || 100}%</strong><input aria-label="图片缩放" type="range" min="50" max="200" step="10" value={prefs.comicZoom || 100} onChange={event => updatePrefs({ comicZoom: Number(event.target.value) })} /></label></> : <><h3>阅读模式</h3><div className="reader-mode-options" role="group" aria-label="阅读模式">{([ ['paged', '翻页'], ['scroll', '滚动'] ] as const).map(([mode, label]) => <button key={mode} aria-pressed={prefs.mode === mode} onClick={() => updatePrefs({ mode })}>{label}</button>)}</div></>}<h3>阅读背景</h3><div className="reader-theme-options">{([['night', '夜间'], ['paper', '护眼'], ['light', '浅色']] as const).map(([theme, label]) => <button key={theme} className={`reader-swatch ${theme}`} aria-pressed={prefs.theme === theme} onClick={() => updatePrefs({ theme })}>{label}</button>)}</div>{!comic && <><label>字号 <strong>{prefs.fontSize} px</strong><input type="range" min="16" max="36" value={prefs.fontSize} onChange={e => updatePrefs({ fontSize: Number(e.target.value) })} /></label><label>行距 <strong>{prefs.lineHeight.toFixed(1)}</strong><input type="range" min="1.4" max="2.6" step="0.1" value={prefs.lineHeight} onChange={e => updatePrefs({ lineHeight: Number(e.target.value) })} /></label><label>正文宽度 <strong>{prefs.width} px</strong><input type="range" min="560" max="1200" step="40" value={prefs.width} onChange={e => updatePrefs({ width: Number(e.target.value) })} /></label><label>字体<select className="input" value={prefs.font} onChange={e => updatePrefs({ font: e.target.value as ReaderPreferences['font'] })}><option value="serif">宋体 / 衬线</option><option value="sans">系统黑体</option></select></label><button className="btn-ghost" onClick={() => updatePrefs(DEFAULT_READER_PREFERENCES)}>恢复默认排版</button></>}<p>{paged ? '鼠标点击左侧上一页，其余区域下一页；支持 ← / →、空格和触摸板滑动。' : '上下滚动正文；空格或 PageUp / PageDown 按屏滚动，← / → 切换章节。'}阅读位置自动保存。</p></div></Drawer>
    <Drawer open={panel === 'sources'} onClose={() => { finder.current?.abort(); cancelSwitch(); setPanel(null); }} title={sourceChoice ? '选择阅读章节' : '切换书源'} width="max-w-[480px]" className="reader-drawer">{sourceChoice ? <><p className="book-muted">新书源 {sourceChoice.source.bookSourceName} 的章节名称不同。请选择继续阅读的位置；确认前保留原书源和进度。</p><input className="input w-full" aria-label="搜索新书源章节" placeholder="搜索章节…" value={tocQuery} disabled={finding} onChange={e => { setTocQuery(e.target.value); setTocCount(150); }} /><div className="reader-toc">{sourceChoice.chapters.filter(c => !tocQuery || c.title.includes(tocQuery)).slice(0, tocCount).map(c => <button key={c.url} disabled={finding} onClick={() => void chooseSourceChapter(sourceChoice, c)}>{c.title}</button>)}</div>{sourceChoice.chapters.filter(c => !tocQuery || c.title.includes(tocQuery)).length > tocCount && <button className="btn-ghost" onClick={() => setTocCount(v => v + 200)}>显示更多章节</button>}<button className="btn-ghost" onClick={() => { cancelSwitch(); setPanel(null); }}>取消换源</button></> : <><p className="book-muted">按书名和作者匹配相同书籍；切换时优先匹配当前章节名称。</p>{finding && <p role="status">正在查找可用书源…</p>}{sourceError && <p role="status" className="book-error">{sourceError}</p>}{alternatives.flatMap(b => (b.alternatives || [b]).map(location => <button key={`${location.sourceId}:${location.bookUrl}`} className="reader-source-option" disabled={finding} onClick={() => void switchSource({ ...b, ...location })}><span><strong>{location.sourceName}</strong><small>{b.name} · {b.author}</small></span><Icon name="chevronRight" /></button>))}{!finding && !alternatives.length && <p className="book-empty">暂未找到书名与作者一致的其他来源</p>}<button className="btn-ghost" disabled={finding} onClick={() => void findSources()}>重新查找</button></>}</Drawer>
  </div>;
}
