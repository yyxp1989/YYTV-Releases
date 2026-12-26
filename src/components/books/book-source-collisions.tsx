'use client';
import { useEffect, useRef, useState } from 'react';
import type { BookCollisionChoice } from '@/lib/books/import-collisions';
import type { BookCollisionReviewState } from './use-source-import-review';
import { Icon } from '../icon';

export function BookSourceCollisions({ state, onSubmit, onCancel }: { state: BookCollisionReviewState; onSubmit: (choices: Record<string, BookCollisionChoice>) => Promise<void>; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), [choices, setChoices] = useState<Record<string, BookCollisionChoice>>({}), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { const el = dialog.current; el?.showModal(); return () => el?.close(); }, []);
  const newCount = state.incoming.length - state.collisions.length, skipped = state.collisions.filter(c => choices[c.incoming.id] === 'skip').length;
  const submit = async () => { if (busy) return; setBusy(true); setError(''); try { await onSubmit(choices); } catch (e) { setError(e instanceof Error ? e.message : '无法处理重复书源'); } finally { setBusy(false); } };
  const batch = (choice: BookCollisionChoice) => setChoices(Object.fromEntries(state.collisions.map(c => [c.incoming.id, choice === 'update' && !c.changed ? 'existing' : choice])));
  return <dialog ref={dialog} role="alertdialog" aria-label="重复书源处理" className="book-import-result" onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!busy) onCancel(); }}>
    <header><div><p>订阅与独立书源已一同比对</p><h2>发现 {state.collisions.length} 个重复书源</h2></div><button className="book-icon-button" aria-label="取消重复书源处理" disabled={busy} onClick={onCancel}><Icon name="close" /></button></header>
    <div className="book-import-result-body"><p>本次新增 {newCount} 个，重复 {state.collisions.length} 个。重复源只保存一份，启停和优先设置保留。</p><p>“使用现有规则”会将已有源加入目标分组；“更新规则”采用导入内容；“跳过”不改变该源或新增分组引用。</p>
      <label className="book-collision-batch">批量处理<select className="input" aria-label="批量处理重复书源" disabled={busy} value="" onChange={e => batch(e.target.value as BookCollisionChoice)}><option value="" disabled>选择批量操作</option><option value="existing">全部使用现有规则</option><option value="update">更新有变化的规则</option><option value="skip">全部跳过重复项</option></select></label>
      {error && <p role="alert" className="book-error">{error}</p>}
      <ul className="book-collision-list">{state.collisions.map(c => <li key={c.incoming.id}><div><strong>{c.incoming.bookSourceName}</strong><small>{new URL(c.incoming.bookSourceUrl).hostname} · 已在 {c.groups.join('、')}</small><small>{c.changed ? '导入的规则有变化' : '规则相同'}</small></div><select className="input" aria-label={`${c.incoming.bookSourceName} 重复处理`} disabled={busy} value={choices[c.incoming.id] || 'existing'} onChange={e => setChoices(before => ({ ...before, [c.incoming.id]: e.target.value as BookCollisionChoice }))}><option value="existing">使用现有规则</option>{c.changed && <option value="update">更新规则</option>}<option value="skip">跳过此源</option></select></li>)}</ul>
    </div><footer><span>继续处理 {state.incoming.length - skipped} 个书源</span><div><button className="btn-ghost" disabled={busy} onClick={onCancel}>取消</button><button className="btn-primary" disabled={busy} onClick={() => void submit()}>{busy ? '正在处理…' : state.incoming.length === skipped ? '跳过并结束' : '继续导入'}</button></div></footer>
  </dialog>;
}
