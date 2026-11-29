'use client';
import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { libraryDB, importBookSources, renameBookSubscription, removeBookSubscription, exportLibrary, importLibrary, removeBookSources, type BookSubscriptionDraft } from '@/lib/books/storage';
import { parseBookSources, readLibraryBackup, BOOK_SOURCE_MAX_BYTES } from '@/lib/books/sources';
import { bookHealthLabel, bookHealthMessage, BOOK_STAGE_LABELS, currentSourceHealth, sourceFingerprint, sourceHealthStale } from '@/lib/books/source-health';
import { INDIVIDUAL_BOOK_GROUP, bookGroupSources } from '@/lib/books/source-groups';
import { readableBookSource } from '@/lib/books/subscription-import';
import type { BookContentType, BookSource, BookSourceHealth } from '@/lib/books/types';
import { sourceContentType } from '@/lib/books/comics';
import { Drawer } from '../drawer';
import { Icon } from '../icon';
import { useToast } from '../toast';
import { useBookSourceProbes } from './use-source-probes';
import { useBookSubscriptionImport } from './use-subscription-import';
import { BookImportResult } from './book-import-result';
import { useSourceImportReview } from './use-source-import-review';
import { BookSourceLogin } from './book-source-login';
import { BookSourceCollisions } from './book-source-collisions';

function externalSource(s: BookSource) { const raw = { ...s }; delete (raw as Record<string, unknown>).id; return raw; }
function sourceJSON(sources: BookSource[]) { return JSON.stringify(sources.map(externalSource), null, 2); }
function download(content: string, name: string) { const url = URL.createObjectURL(new Blob([content], { type: 'application/json' })), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
export function BookSourcesPanel({ initialType = 'text' }: { initialType?: BookContentType }) {
  const sources = useLiveQuery(() => libraryDB.sources.toArray(), []), results = useLiveQuery(() => libraryDB.sourceHealth.toArray(), []), groups = useLiveQuery(() => libraryDB.sourceGroups.toArray(), []), { toast } = useToast();
  const kindId = useId();
  const fileRef = useRef<HTMLInputElement>(null), restoreRef = useRef<HTMLInputElement>(null);
  const fileImporting = useRef(false), dragDepth = useRef(0);
  const [draggingFile, setDraggingFile] = useState(false);
  const [query, setQuery] = useState(''), [pending, setPending] = useState<ReturnType<typeof parseBookSources> | null>(null), [saving, setBusy] = useState(false), [error, setError] = useState('');
  const [view, setView] = useState<'subscription' | 'individual'>('subscription'), [groupId, setGroupId] = useState(''), [subscriptionTitle, setSubscriptionTitle] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null), [probeGroupId, setProbeGroupId] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set()), [filter, setFilter] = useState('all'), [sort, setSort] = useState('preferred'), [contentType, setContentType] = useState<BookContentType>(initialType);
  const [urlOpen, setUrlOpen] = useState(false), [url, setUrl] = useState(''), [keyword, setKeyword] = useState(''), [expanded, setExpanded] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ id?: string; text: string } | null>(null), [windowCount, setWindowCount] = useState(60);
  const editorSection = useRef<HTMLDivElement>(null), editorOpen = editor !== null;
  useEffect(() => { if (editorOpen || urlOpen) editorSection.current?.scrollIntoView({ block: 'nearest' }); }, [editorOpen, urlOpen]);
  const failed = useCallback((message: string) => setError(message), []), probes = useBookSourceProbes(failed);
  const importReview = useSourceImportReview();
  const automation = useBookSubscriptionImport(failed, importReview.review), busy = saving || automation.active || !!importReview.pending;
  const typedSources = (sources || []).filter(s => sourceContentType(s) === contentType), typedIds = new Set(typedSources.map(s => s.id));
  const sourceLabel = contentType === 'comic' ? '漫画源' : '书源', independentLabel = `独立${sourceLabel}`;
  const subscriptions = (groups || []).filter(g => g.kind === 'subscription' && (!g.sourceIds.length || g.sourceIds.some(id => typedIds.has(id)))).sort((a, b) => a.createdAt - b.createdAt);
  const group = subscriptions.find(g => g.id === groupId);
  const activeId = view === 'individual' ? INDIVIDUAL_BOOK_GROUP : group?.id || '';
  const scope = bookGroupSources(typedSources, groups || [], activeId);
  const individualCount = bookGroupSources(typedSources, groups || [], INDIVIDUAL_BOOK_GROUP).length;
  const changeView = (next: 'subscription' | 'individual', id = '') => { setView(next); setGroupId(id); setSelected(new Set()); setQuery(''); setFilter('all'); setExpanded(null); setWindowCount(60); setPending(null); setEditor(null); setUrlOpen(false); setError(''); setRenaming(null); };
  const changeType = (next: BookContentType) => { setContentType(next); changeView(view); setKeyword(''); setProbeGroupId(''); };
  const focusImportedType = (rows: BookSource[]) => { if (rows.length && !rows.some(s => sourceContentType(s) === contentType)) setContentType(sourceContentType(rows[0])); };
  const healthMap = new Map((results || []).map(h => [h.sourceId, h]));
  const health = (s: BookSource) => currentSourceHealth(s, healthMap.get(s.id));
  const verificationCount = scope.filter(s => health(s)?.verification).length;
  const chosen = scope.filter(s => selected.has(s.id)), issues = scope.filter(s => health(s) && health(s)!.status !== 'ready');
  const visible = scope.filter(s => {
    const h = health(s), untested = !h || sourceHealthStale(h);
    return `${s.bookSourceName} ${s.bookSourceGroup || ''} ${new URL(s.bookSourceUrl).hostname}`.toLowerCase().includes(query.toLowerCase()) && (filter === 'all' || filter === 'untested' && untested || filter === 'issues' && !!h && h.status !== 'ready' || filter === 'ready' && h?.status === 'ready' || filter === 'disabled' && !s.enabled);
  }).sort((a, b) => sort === 'name' ? a.bookSourceName.localeCompare(b.bookSourceName, 'zh-CN') : sort === 'recent' ? (health(b)?.checkedAt || 0) - (health(a)?.checkedAt || 0) : sort === 'speed' ? Number(health(b)?.status === 'ready') - Number(health(a)?.status === 'ready') || (health(a)?.ms ?? Infinity) - (health(b)?.ms ?? Infinity) : Number(!!b.preferred) - Number(!!a.preferred));
  const mutate = async (action: () => Promise<unknown>) => { setError(''); try { await action(); } catch (e) { setError(e instanceof Error ? e.message : '书源配置保存失败，请重试'); } };
  const requestRemoval = (rows: BookSource[]) => { if (busy || probes.active) return; void mutate(async () => { await removeBookSources(rows.map(s => s.id), activeId); setSelected(before => new Set([...before].filter(id => !rows.some(s => s.id === id)))); toast(`已移除 ${rows.length} 个书源，阅读资料保留`, 'success'); }); };
  const importUrl = async (draft: BookSubscriptionDraft, file?: { sources: BookSource[]; name: string }) => {
    if (busy || probes.active) return; setError('');
    const result = await automation.run(draft, file);
    if (result) { const importedGroup = await libraryDB.sourceGroups.get(result.groupId); const ids = new Set(importedGroup?.sourceIds); focusImportedType((await libraryDB.sources.toArray()).filter(s => ids.has(s.id))); changeView('subscription', result.groupId); toast(`${result.imported} 个可读源已归入「${result.name}」，按书源 / 漫画源分类显示`, result.imported ? 'success' : 'info'); }
  };
  const saveIndependent = async (rows: BookSource[]) => {
    if (!rows.length) { toast('已跳过全部重复书源，配置未改变', 'info'); return; }
    setBusy(true); try { await importBookSources(rows, true); focusImportedType(rows); changeView('individual'); toast(`已导入 ${rows.length} 个源，按书源 / 漫画源分类显示`, 'success'); } finally { setBusy(false); }
  };
  const importFile = async (file?: File) => {
    if (!file || busy || probes.active || fileImporting.current) return;
    fileImporting.current = true;
    try {
      if (file.size > BOOK_SOURCE_MAX_BYTES) throw new Error('书源 JSON 不能超过 10 MB'); setError(''); setPending(null);
      const parsed = parseBookSources(await file.text());
      if (view === 'subscription') await importUrl({ name: subscriptionTitle }, { sources: parsed.sources, name: file.name });
      else { const reviewed = await importReview.review(parsed.sources); if (!reviewed) return; if (reviewed.reviewed) await saveIndependent(reviewed.sources); else setPending(parsed); }
    } catch (e) { setError(e instanceof Error ? e.message : '无法读取文件'); }
    finally { fileImporting.current = false; }
  };
  const dropBlocked = busy || probes.active || !!automation.result?.issues.length;
  const resetFileDrag = () => { dragDepth.current = 0; setDraggingFile(false); };
  const dragFiles = (event: DragEvent<HTMLDivElement>, entering = false) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = dropBlocked || fileImporting.current ? 'none' : 'copy';
    if (entering) { dragDepth.current++; if (!dropBlocked && !fileImporting.current) setDraggingFile(true); }
  };
  const dropFile = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.files.length) return;
    event.preventDefault(); event.stopPropagation(); resetFileDrag();
    if (dropBlocked || fileImporting.current) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length !== 1) { setError('请一次拖入一个 JSON 文件'); return; }
    const file = files[0];
    if (!/\.json$/i.test(file.name) && file.type !== 'application/json') { setError('请拖入 JSON 文件'); return; }
    void importFile(file);
  };
  const confirm = async () => {
    if (!pending || busy) return;
    try { const reviewed = await importReview.review(pending.sources); if (reviewed) { await saveIndependent(reviewed.sources); setPending(null); } }
    catch (e) { setError(e instanceof Error ? e.message : '书源未能保存，请重试'); }
  };
  const saveEditor = async () => {
    if (!editor || busy) return; setBusy(true); setError('');
    try { const parsed = parseBookSources(editor.text); if (parsed.sources.length !== 1 || parsed.skipped) throw new Error('编辑器中请保留一个完整的 Legado 3 文本或漫画书源'); if (editor.id && parsed.sources[0].id !== editor.id) throw new Error('更换来源地址请使用“新增书源”，并在阅读页换源，以保留原有进度'); const reviewed = editor.id ? { sources: parsed.sources } : await importReview.review(parsed.sources); if (!reviewed) return; if (!reviewed.sources.length) { setEditor(null); toast('已跳过重复书源，配置未改变', 'info'); return; } await importBookSources(reviewed.sources, !editor.id); focusImportedType(reviewed.sources); setEditor(null); toast('书源已保存，规则变更后可重新测活', 'success'); }
    catch (e) { setError(e instanceof Error ? e.message : '保存失败'); } finally { setBusy(false); }
  };
  const restore = async (file?: File) => { if (!file) return; setError(''); try { if (file.size > 20 * 1024 * 1024) throw new Error('图书馆备份不能超过 20 MB'); await importLibrary(readLibraryBackup(JSON.parse(await file.text()))); toast('已合并图书馆资料和阅读进度', 'success'); } catch (e) { setError(e instanceof Error ? e.message : '图书馆备份读取失败'); } };
  const bulkEnable = (enabled: boolean) => mutate(() => libraryDB.transaction('rw', libraryDB.sources, async () => { for (const source of chosen) await libraryDB.sources.update(source.id, { enabled }); }));
  const begin = (rows: BookSource[]) => { if (busy) return; setError(''); setProbeGroupId(activeId); void probes.run(rows, keyword); };
  const sourceControls = scope.length ? <>
    <details className="book-source-advanced"><summary>检测与高级管理</summary>      <section className="book-probe-controls" aria-label="书源检测"><label>测活关键词<input className="input" aria-label="测活关键词" placeholder="留空使用来源测试词" value={keyword} maxLength={100} disabled={busy || probes.active} onChange={e => setKeyword(e.target.value)} /></label><div className="book-inline-actions"><button className="btn-primary" disabled={busy || probes.active || !scope.some(s => s.enabled)} onClick={() => begin(scope.filter(s => s.enabled))}>测活已启用</button><button className="btn-ghost" disabled={busy || probes.active || !chosen.length} onClick={() => begin(chosen)}>测活所选</button><button className="btn-ghost" disabled={busy || probes.active || !issues.length} onClick={() => begin(issues)}>重试异常</button>{probes.active && <button className="btn-ghost" onClick={probes.cancel}>停止检测</button>}</div><p role="status">{probes.progress.total && probeGroupId === activeId ? `${probes.active ? '正在检测' : probes.progress.cancelled ? '已停止' : '检测完成'} · ${probes.progress.completed} / ${probes.progress.total}` : '只检测当前分组；读取一个章节样本，不增加关注或阅读记录。'}</p></section>
    </details>
      {verificationCount > 0 && <p role="status" className="book-probe-verification-notice">{verificationCount} 个书源需要图片验证。{probes.active ? '其他书源继续检测，完成后可逐个输入验证码。' : '点击对应书源的“输入验证码并继续”，验证后会自动重测。'}</p>}
      <div className="book-source-filters"><input className="input" aria-label="搜索书源" placeholder="搜索名称、分组或域名…" value={query} onChange={e => { setQuery(e.target.value); setWindowCount(60); }} /><select className="input" aria-label="书源状态筛选" value={filter} onChange={e => { setFilter(e.target.value); setWindowCount(60); }}><option value="all">全部状态</option><option value="ready">阅读正常</option><option value="issues">检测异常 / 部分可用</option><option value="untested">未测 / 需复测</option><option value="disabled">已停用</option></select><select className="input" aria-label="书源排序" value={sort} onChange={e => setSort(e.target.value)}><option value="preferred">优先在前</option><option value="speed">检测响应最快</option><option value="recent">最近检测</option><option value="name">名称排序</option></select></div>
      <div className="book-source-bulk"><label><input type="checkbox" aria-label="选择当前筛选书源" checked={visible.length > 0 && visible.every(s => selected.has(s.id))} onChange={e => setSelected(before => { const next = new Set(before); for (const s of visible) if (e.target.checked) next.add(s.id); else next.delete(s.id); return next; })} />选择当前筛选</label><span>{scope.filter(s => s.enabled).length} / {scope.length} 已启用{chosen.length ? ` · 已选 ${chosen.length}` : ''}</span>{chosen.length > 0 && <div className="book-inline-actions"><button className="btn-ghost" onClick={() => void bulkEnable(true)}>启用所选</button><button className="btn-ghost" onClick={() => void bulkEnable(false)}>停用所选</button><button className="btn-ghost" disabled={busy || probes.active} onClick={() => requestRemoval(chosen)}>移除所选</button></div>}<button type="button" className="btn-ghost book-source-export" disabled={busy || !chosen.length} title={chosen.length ? `导出已勾选的 ${chosen.length} 个书源` : '请先勾选要导出的书源'} onClick={() => download(sourceJSON(chosen), contentType === 'comic' ? 'YYTV-Legado3-comic-sources.json' : 'YYTV-Legado3-book-sources.json')}>导出所选</button></div>
      <div className="book-source-list">{visible.slice(0, windowCount).map(s => {
        const h = health(s), running = probes.running.includes(s.id), stale = h && sourceHealthStale(h);
        return <article className="book-source-card" key={s.id} data-source-id={s.id} aria-label={`${s.bookSourceName} 书源`}><div className="book-source-card-heading"><label><input type="checkbox" aria-label={`选择 ${s.bookSourceName}`} checked={selected.has(s.id)} onChange={e => setSelected(before => { const next = new Set(before); if (e.target.checked) next.add(s.id); else next.delete(s.id); return next; })} /><strong>{s.bookSourceName}</strong><span className="book-source-type">{s.bookSourceType === 2 ? '漫画' : '文本'}</span></label><span className={`book-health-badge ${h?.verification && !running ? 'verification' : running ? 'checking' : h?.status || 'untested'}`}>{running ? '检测中…' : h ? bookHealthLabel(h) : '未检测'}</span></div><p className="book-source-host">{new URL(s.bookSourceUrl).hostname}{s.bookSourceGroup ? ` · ${s.bookSourceGroup}` : ''}</p>
        {h && <p className="book-source-check-time">{new Date(h.checkedAt).toLocaleString('zh-CN', { hour12: false })} · {(h.ms / 1000).toFixed(1)} 秒{stale ? ' · 需复测' : ''}</p>}{h && h.status !== 'ready' && <p className="book-source-check-message">{bookHealthMessage(h)}</p>}
        <div className="book-source-actions"><label><input type="checkbox" aria-label={`启用 ${s.bookSourceName}`} checked={s.enabled} disabled={busy} onChange={e => void mutate(() => libraryDB.sources.update(s.id, { enabled: e.target.checked }))} />启用</label><label><input type="checkbox" aria-label={`优先 ${s.bookSourceName}`} checked={!!s.preferred} disabled={busy} onChange={e => void mutate(() => libraryDB.sources.update(s.id, { preferred: e.target.checked }))} />优先</label><button className={h?.verification ? 'btn-primary' : 'btn-ghost'} disabled={busy || probes.active} onClick={() => begin([s])}>{h?.verification ? '输入验证码并继续' : '测活'}</button><button className="btn-ghost" aria-expanded={expanded === s.id} onClick={() => setExpanded(expanded === s.id ? null : s.id)}>详情</button><button className="book-icon-button" title={`编辑 ${s.bookSourceName}`} aria-label={`编辑 ${s.bookSourceName}`} onClick={() => { setEditor({ id: s.id, text: JSON.stringify(externalSource(s), null, 2) }); setError(''); }}><Icon name="edit" /></button><button className="book-icon-button" disabled={busy || probes.active} title={`移除 ${s.bookSourceName}`} aria-label={`移除 ${s.bookSourceName}`} onClick={() => requestRemoval([s])}><Icon name="trash" /></button></div><BookSourceLogin key={`${s.id}:${sourceFingerprint(s)}`} source={s} health={h} disabled={busy || probes.active} onSaved={async current => { setProbeGroupId(activeId); await probes.run([current], keyword); }} />{expanded === s.id && <SourceDiagnostics source={s} health={h} />}</article>;
      })}</div>
      {!visible.length && <p className="book-muted">没有匹配的书源</p>}{visible.length > windowCount && <button className="btn-ghost" onClick={() => setWindowCount(v => v + 60)}>显示更多书源</button>}
  </> : <p className="book-group-empty">当前分组暂无书源。</p>;
  return <div className={`book-sources-panel${draggingFile && !dropBlocked ? ' is-file-dragging' : ''}`} onDragEnter={e => dragFiles(e, true)} onDragOver={e => dragFiles(e)} onDragLeave={e => { if (!dragDepth.current) return; e.preventDefault(); e.stopPropagation(); dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDraggingFile(false); }} onDrop={dropFile} onDragEnd={resetFileDrag}>
    <div className="book-panel-heading"><div><h3>书源管理</h3><p>{view === 'subscription' ? '订阅链接和 JSON 文件都会自动去重、测活并整理成组。' : '手动新增或批量导入，确认后保存；可按需测活。'}</p></div></div>
    <div className="book-source-kind-tabs" role="tablist" aria-label="来源类型" onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      if (!buttons.length) return; event.preventDefault();
      const next = event.key === 'Home' ? buttons[0] : event.key === 'End' ? buttons[buttons.length - 1] : buttons.find(button => button !== event.target);
      next?.click(); next?.focus();
    }}>
      {(['text', 'comic'] as const).map(type => <button key={type} id={`${kindId}-${type}`} role="tab" aria-label={type === 'comic' ? '漫画源' : '书源'} aria-selected={contentType === type} aria-controls={`${kindId}-panel`} tabIndex={contentType === type ? 0 : -1} disabled={busy || probes.active || !!automation.result?.issues.length} onClick={() => changeType(type)}>{type === 'comic' ? '漫画源' : '书源'}<span>{(sources || []).filter(s => sourceContentType(s) === type).length}</span></button>)}
    </div>
    <section role="tabpanel" id={`${kindId}-panel`} aria-labelledby={`${kindId}-${contentType}`}>
    <div className="book-source-tabs" role="tablist" aria-label={`${sourceLabel}管理方式`}>
      <button role="tab" aria-label="订阅" aria-selected={view === 'subscription'} disabled={busy} onClick={() => changeView('subscription')}>订阅<span>{subscriptions.length}</span></button>
      <button role="tab" aria-label={independentLabel} aria-selected={view === 'individual'} disabled={busy} onClick={() => changeView('individual')}>{independentLabel}<span>{individualCount}</span></button>
    </div>
    <div className="book-source-import-tools" role="group" aria-label="书源添加操作">
      <button type="button" className="btn-primary" disabled={busy || probes.active} onClick={() => { if (view === 'subscription') { setUrlOpen(v => !v); setSubscriptionTitle(''); setUrl(''); setPending(null); setEditor(null); } else { setEditor({ text: '' }); setUrlOpen(false); } }}><Icon name="plus" />{view === 'subscription' ? '添加订阅' : `新增${sourceLabel}`}</button>
      <button type="button" className="btn-ghost" disabled={busy || probes.active} onClick={() => fileRef.current?.click()}>导入 JSON</button>
    </div>
    <p className="book-source-drop-hint" role="status">{draggingFile && !dropBlocked ? `松开文件，导入到${sourceLabel} / ${view === 'subscription' ? '订阅' : '独立源'}` : '也可将 JSON 文件拖到此区域导入'}</p>
    <input hidden ref={fileRef} type="file" accept=".json,application/json" onChange={e => { void importFile(e.target.files?.[0]); e.target.value = ''; }} /><input hidden ref={restoreRef} type="file" accept=".json,application/json" disabled={busy} onChange={e => { void restore(e.target.files?.[0]); e.target.value = ''; }} />
    {error && <p role="alert" className="book-error">{error}</p>}
    <div ref={editorSection}>{urlOpen && <form className="book-source-editor book-subscription-form" onSubmit={e => { e.preventDefault(); void importUrl({ name: subscriptionTitle, url }); }}><h4>添加订阅</h4><label>订阅地址<input className="input" type="url" required disabled={busy} value={url} onChange={e => setUrl(e.target.value)} placeholder="粘贴 Legado 3 订阅链接" /></label><label>订阅名称（选填）<input className="input" maxLength={80} disabled={busy} value={subscriptionTitle} onChange={e => setSubscriptionTitle(e.target.value)} placeholder="留空自动命名" /></label><p>自动与已有书源去重并检测；可读的归入订阅组，未通过的单独列出。</p><div className="book-inline-actions"><button type="button" className="btn-ghost" disabled={busy} onClick={() => setUrlOpen(false)}>取消</button><button className="btn-primary" disabled={busy || probes.active}>{busy ? '正在处理…' : '添加并检测'}</button></div></form>}
    {editor && <section className="book-source-editor"><h4>{editor.id ? `编辑${sourceLabel} JSON` : `新增${sourceLabel}`}</h4><label>Legado 3 JSON<textarea className="input" aria-label="Legado 3 JSON" spellCheck={false} disabled={busy} value={editor.text} onChange={e => setEditor({ ...editor, text: e.target.value })} placeholder={`粘贴一个完整的 Legado 3 ${sourceLabel} JSON`} /></label><p>只修改当前书源；关注和阅读进度会保留。</p><div className="book-inline-actions"><button className="btn-ghost" disabled={busy} onClick={() => setEditor(null)}>取消编辑</button><button className="btn-primary" disabled={busy} onClick={() => void saveEditor()}>保存书源</button></div></section>}
    </div>
    {automation.active && <section className="book-auto-import" role="status" aria-live="polite"><strong>{automation.phase === 'fetch' ? '正在读取订阅…' : automation.phase === 'review' ? '正在核对已有书源…' : '正在自动去重和测活'}</strong>{automation.phase === 'probe' && <><progress value={automation.progress.completed} max={Math.max(1, automation.progress.total)} /><p>{automation.progress.completed} / {automation.progress.total} 个已处理{automation.progress.reused ? ` · 复用 ${automation.progress.reused} 个近期检测结果` : ''}</p></>}<button className="btn-ghost" onClick={() => { automation.cancel(); setError('已停止，本次未更改书源'); }}>停止处理</button></section>}
    {pending && <section className="book-import-preview" aria-label="书源导入预览"><h4>确认导入</h4><ul><li>{pending.sources.length} 个源，按地址去重并自动归入“书源”或“漫画源”的独立列表</li><li>已有书源的启停、优先状态保留，更新其规则</li><li>确认后直接保存，不自动测活；可在列表中手动检测</li>{pending.skipped > 0 && <li>跳过 {pending.skipped} 个不支持的类型或无效条目</li>}{pending.duplicates > 0 && <li>合并 {pending.duplicates} 个重复条目</li>}</ul><div className="book-import-names">{pending.sources.map(s => <span key={s.id}>{s.bookSourceName}</span>)}</div><div className="book-inline-actions"><button className="btn-ghost" disabled={busy} onClick={() => setPending(null)}>取消</button><button className="btn-primary" disabled={busy} onClick={() => void confirm()}>{busy ? '正在保存…' : '确认导入'}</button></div></section>}
    {sources === undefined || groups === undefined ? <p role="status">正在读取书源…</p> : view === 'individual' ? sourceControls : <section className="book-subscriptions" aria-label="已导入的订阅分组">
      {subscriptions.length > 0 && <div className="book-subscriptions-heading"><h4>已订阅</h4><span>{subscriptions.length} 个分组</span></div>}
      {subscriptions.map(subscription => {
        const members = bookGroupSources(typedSources, groups, subscription.id), readable = members.filter(s => { const h = health(s); return h && readableBookSource(h); }).length;
        const open = group?.id === subscription.id, excludedCount = (subscription.excludedSourceIds || []).filter(id => typedIds.has(id)).length, mixed = sources.some(s => subscription.sourceIds.includes(s.id) && sourceContentType(s) !== contentType);
        return <section key={subscription.id} className={`book-subscription-group${open ? ' is-expanded' : ''}`} data-subscription-id={subscription.id}>
          <button className="book-subscription-heading" aria-label={`${open ? '收起' : '展开'}订阅 ${subscription.name}`} aria-expanded={open} aria-controls={`subscription-content-${subscription.id}`} disabled={busy} onClick={() => changeView('subscription', open ? '' : subscription.id)}><Icon name="chevronDown" /><span><strong>{subscription.name}</strong><small>{members.length} 个书源{readable ? ` · ${readable} 个可读` : ''}{excludedCount ? ` · ${excludedCount} 个未通过` : ''}</small></span><span className="book-subscription-count">{members.length}</span></button>
          {open && <div className="book-subscription-content" id={`subscription-content-${subscription.id}`}><section className="book-subscription-info" aria-label="当前订阅">{mixed && <p>此订阅含书源和漫画源，更新和名称共用；移除仅影响当前分页。</p>}<p>{subscription.url || '从本地 JSON 文件导入'}{subscription.fetchedAt ? ` · 最近处理 ${new Date(subscription.fetchedAt).toLocaleString('zh-CN', { hour12: false })}` : ''}</p><div className="book-inline-actions">{subscription.url && <button className="btn-ghost" disabled={busy || probes.active} onClick={() => void importUrl({ id: subscription.id, name: subscription.name, url: subscription.url })}>更新订阅</button>}<button className="btn-ghost" disabled={busy} onClick={() => setRenaming({ id: subscription.id, name: subscription.name })}>重命名</button><button className="btn-ghost" title={`移除此分组中的${sourceLabel}，保留另一类型的源、其他订阅共用源和阅读资料`} disabled={busy || probes.active} onClick={() => void mutate(async () => { const removed = await removeBookSubscription(subscription.id, contentType); changeView('subscription'); toast(`已移除此类分组及 ${removed.removed} 个${sourceLabel}${removed.shared ? `，${removed.shared} 个共用书源保留在其他订阅组` : ''}，阅读资料保留`, 'success'); })}>移除分组</button></div></section>
            {renaming?.id === subscription.id && <form className="book-source-editor" onSubmit={e => { e.preventDefault(); void mutate(async () => { await renameBookSubscription(renaming.id, renaming.name); setRenaming(null); }); }}><label>新的订阅名称<input className="input" required maxLength={80} disabled={busy} value={renaming.name} onChange={e => setRenaming({ ...renaming, name: e.target.value })} /></label><div className="book-inline-actions"><button type="button" className="btn-ghost" onClick={() => setRenaming(null)}>取消</button><button className="btn-primary">保存名称</button></div></form>}
            {sourceControls}
          </div>}
        </section>;
      })}
      {!subscriptions.length && !urlOpen && <div className="book-empty"><Icon name="book" /><h3>还没有{sourceLabel}订阅</h3><p>添加订阅链接或导入 JSON，系统会按来源类型分别显示。</p></div>}
    </section>}
    </section>
    <details className="book-backup-section"><summary>图书馆资料备份</summary><p>包含书源、漫画源及订阅分组、我的书单、书架、阅读进度和阅读设置；恢复时合并资料，保留较新的进度。仅分享源规则请用“导出所选”，原样保留分组请在此导出和恢复。</p><div className="book-inline-actions"><button className="btn-ghost" disabled={busy} onClick={() => void exportLibrary().then(data => download(JSON.stringify(data), 'YYTV-library-backup.json')).catch(() => setError('图书馆备份导出失败'))}>导出图书馆</button><button className="btn-ghost" disabled={busy} onClick={() => restoreRef.current?.click()}>恢复图书馆</button></div></details>
    {automation.result && automation.result.issues.length > 0 && <BookImportResult result={automation.result} onClose={automation.dismiss} onSubmitted={counts => { const groupId = automation.result!.groupId; automation.dismiss(); changeView(counts.subscription ? 'subscription' : 'individual', counts.subscription ? groupId : ''); toast(`已提交：${counts.subscription} 个加入订阅分组，${counts.individual} 个加入独立书源`, 'success'); }} />}
    {importReview.pending && <BookSourceCollisions state={importReview.pending} onSubmit={importReview.submit} onCancel={importReview.cancel} />}
  </div>;
}

function SourceDiagnostics({ source, health }: { source: BookSource; health?: BookSourceHealth }) {
  const capabilities = [source.ruleSearch ? '搜索' : '', source.ruleExplore || source.exploreUrl ? '发现' : '', source.ruleToc ? '目录' : '', source.ruleContent ? '正文' : ''].filter(Boolean).join(' / ');
  return <section className="book-source-diagnostics" aria-label="检测详情"><p>规则声明：{capabilities || '未提供'}</p>{!health ? <p>尚无当前规则的检测结果，点击“测活”检查。</p> : <><ol>{health.steps.map(step => <li key={step.stage} className={`is-${step.status}`}><span>{BOOK_STAGE_LABELS[step.stage]}</span><strong>{step.status === 'ok' ? '通过' : step.status === 'skipped' ? '未提供' : step.status === 'empty' ? '无样本' : '失败'}</strong><p>{step.message}</p><small>{step.ms} ms</small></li>)}</ol>{health.bookName && <p>检测样本：{health.bookName}</p>}{health.characterCount !== undefined && <p>正文样本：{health.characterCount} 字符</p>}</>}</section>;
}
export function BookSourcesDrawer({ open, onClose, initialType = 'text' }: { open: boolean; onClose: () => void; initialType?: BookContentType }) { return <Drawer open={open} onClose={onClose} title="书源管理" width="max-w-[620px]" className="book-source-drawer"><BookSourcesPanel initialType={initialType} /></Drawer>; }
