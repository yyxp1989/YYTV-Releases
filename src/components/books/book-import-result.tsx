'use client';
import { useEffect, useRef, useState } from 'react';
import type { BookSubscriptionImportResult } from '@/lib/books/subscription-import';
import { bookImportIssueMessage, bookImportLoginHint, defaultBookImportDestination, groupBookImportIssues, submitBookImportChoices, type BookImportDestination, type BookImportSubmission } from '@/lib/books/import-review';
import { bookHealthLabel } from '@/lib/books/source-health';
import { Icon } from '../icon';

export function BookImportResult({ result, onClose, onSubmitted }: { result: BookSubscriptionImportResult; onClose: () => void; onSubmitted: (counts: BookImportSubmission) => void }) {
  const dialog = useRef<HTMLDialogElement>(null), [selected, setSelected] = useState<Set<string>>(new Set()), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [targets, setTargets] = useState<Record<string, BookImportDestination>>(() => Object.fromEntries(result.issues.map(issue => [issue.source.id, defaultBookImportDestination(issue)])));
  const groups = groupBookImportIssues(result.issues), selectable = result.issues.filter(issue => !issue.conflict);
  const subscribed = [...selected].filter(id => targets[id] === 'subscription').length, individual = selected.size - subscribed;
  useEffect(() => { const node = dialog.current; node?.showModal(); return () => node?.close(); }, []);
  const toggle = (ids: string[], checked: boolean) => setSelected(before => { const next = new Set(before); for (const id of ids) if (checked) next.add(id); else next.delete(id); return next; });
  const batch = (ids: string[], target: BookImportDestination) => setTargets(before => ({ ...before, ...Object.fromEntries(ids.filter(id => selected.has(id)).map(id => [id, target])) }));
  const allIds = selectable.map(issue => issue.source.id);
  const submit = async () => {
    if (busy || !selected.size) return; setBusy(true); setError('');
    try { onSubmitted(await submitBookImportChoices(result, Object.fromEntries([...selected].map(id => [id, targets[id]])))); }
    catch (error) { setError(error instanceof Error ? error.message : '所选书源未能保存，请重试'); } finally { setBusy(false); }
  };
  return <dialog ref={dialog} role="alertdialog" aria-label="订阅测活结果" className="book-import-result" onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header><div><p>{result.name}</p><h2>{result.issues.length} 个书源未通过测活</h2></div><button className="book-icon-button" aria-label="关闭测活结果" disabled={busy} onClick={onClose}><Icon name="close" /></button></header>
    <div className="book-import-result-body"><p className="book-import-summary">{result.imported} 个可读源已归入订阅组 · {result.duplicates} 个与已有源重复并已合并{result.reused ? ` · 复用 ${result.reused} 个近期检测结果` : ''}</p><p>按原因分组，可批量勾选并设置添加位置，最后点击“提交确认”。新加入的未验证源默认停用；已有源保留原配置和启停设置。</p>
      {error && <p className="book-error" role="alert">{error}</p>}
      {selectable.length > 0 && <div className="book-import-batch"><label className="book-import-select-all"><input type="checkbox" aria-label="选择所有未通过书源" ref={node => { if (node) node.indeterminate = selected.size > 0 && selected.size < selectable.length; }} disabled={busy} checked={allIds.every(id => selected.has(id))} onChange={e => toggle(allIds, e.target.checked)} />全选</label><div><button type="button" className="btn-ghost" disabled={busy || !selected.size} onClick={() => batch(allIds, 'subscription')}>选中项 → 订阅分组</button><button type="button" className="btn-ghost" disabled={busy || !selected.size} onClick={() => batch(allIds, 'individual')}>选中项 → 独立书源</button></div></div>}
      {groups.map(group => {
        const ids = group.issues.filter(issue => !issue.conflict).map(issue => issue.source.id), count = ids.filter(id => selected.has(id)).length;
        return <details key={group.reason} open className="book-import-reason-group" data-reason={group.reason}>
          <summary><strong>{group.title}</strong><span>{group.issues.length} 个{count ? ` · 已选 ${count}` : ''}</span></summary><div className="book-import-reason-content"><p className="book-import-reason-description">{group.description}</p>
            {ids.length > 0 && <div className="book-import-batch is-group"><label><input type="checkbox" aria-label={`选择“${group.title}”分组全部书源`} ref={node => { if (node) node.indeterminate = count > 0 && count < ids.length; }} disabled={busy} checked={count === ids.length} onChange={e => toggle(ids, e.target.checked)} />本组全选</label><div><button className="btn-ghost" aria-label={`将“${group.title}”选中项加入订阅分组`} disabled={busy || !count} onClick={() => batch(ids, 'subscription')}>设为订阅分组</button><button className="btn-ghost" aria-label={`将“${group.title}”选中项加入独立书源`} disabled={busy || !count} onClick={() => batch(ids, 'individual')}>设为独立书源</button></div></div>}
            <ul>{group.issues.map(issue => <li key={issue.source.id}><div className="book-import-entry"><input id={`review-${issue.source.id}`} type="checkbox" aria-label={`保留 ${issue.source.bookSourceName}`} disabled={busy || issue.conflict} checked={selected.has(issue.source.id)} onChange={e => toggle([issue.source.id], e.target.checked)} /><div className="book-import-entry-copy"><label htmlFor={`review-${issue.source.id}`}><strong>{issue.source.bookSourceName}</strong></label><small>{new URL(issue.source.bookSourceUrl).hostname} · {bookHealthLabel(issue.health)}{issue.existing ? ' · 已有配置保留' : ''}</small><p>{bookImportIssueMessage(issue)}</p>{bookImportLoginHint(issue) && <small className="book-import-login-hint">书源说明另有登录 / Cookie 要求，补充后仍需复测。</small>}</div><label className="book-import-destination"><span>添加到</span><select className="input" aria-label={`${issue.source.bookSourceName} 添加位置`} disabled={busy || issue.conflict} value={targets[issue.source.id]} onChange={e => { setTargets(before => ({ ...before, [issue.source.id]: e.target.value as BookImportDestination })); toggle([issue.source.id], true); }}><option value="subscription">订阅分组</option><option value="individual">独立书源</option></select></label></div></li>)}</ul>
          </div></details>;
      })}
    </div><footer><span>已选 {selected.size} 个 · 订阅分组 {subscribed} · 独立书源 {individual}</span><div><button className="btn-ghost" disabled={busy} onClick={onClose}>暂不添加</button><button className="btn-primary" disabled={busy || !selected.size} onClick={() => void submit()}>{busy ? '正在提交…' : '提交确认'}</button></div></footer>
  </dialog>;
}
