'use client';

import { useState } from 'react';
import { importBookSources } from '@/lib/books/storage';
import { sourceContentType } from '@/lib/books/comics';
import { readBookSourceFile } from '@/lib/books/sources';
import type { BookContentType } from '@/lib/books/types';
import { BookSourceCollisions } from './book-source-collisions';
import { BookImportResult } from './book-import-result';
import { useSourceImportReview } from './use-source-import-review';
import { useBookSubscriptionImport } from './use-subscription-import';

export function BookSourceFileStep({ file, type, onDone, onWorking }: {
  file: File;
  type: BookContentType;
  onDone: (summary: string) => void;
  onWorking: (working: boolean) => void;
}) {
  const [destination, setDestination] = useState<'individual' | 'subscription'>('individual');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const review = useSourceImportReview();
  const automation = useBookSubscriptionImport(setError, review.review);
  const label = type === 'comic' ? '漫画源' : '书源';

  async function run() {
    setBusy(true);
    onWorking(true);
    setError('');
    try {
      const { sources, skipped } = await readBookSourceFile(file);
      if (skipped || sources.some(source => sourceContentType(source) !== type)) {
        throw new Error(`${label}文件包含无效条目或其他类型的书源`);
      }
      if (destination === 'subscription') {
        const result = await automation.run({ name }, { sources, name: file.name, preserveEnabled: true });
        if (result && !result.issues.length) onDone(`已处理 ${result.imported} 个`);
      } else {
        const reviewed = await review.review(sources);
        if (!reviewed) return;
        if (reviewed.sources.length) await importBookSources(reviewed.sources, true);
        onDone(reviewed.sources.length ? `已处理 ${reviewed.sources.length} 个` : '已跳过重复项');
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : '导入失败，请重试');
    } finally {
      setBusy(false);
      onWorking(false);
    }
  }

  const result = automation.result;
  return <div className="space-y-3">
    <label className="flex flex-wrap items-center justify-between gap-2 text-sm">
      保存位置
      <select className="input" value={destination} disabled={busy}
        onChange={event => setDestination(event.target.value === 'subscription' ? 'subscription' : 'individual')}>
        <option value="individual">独立{label}</option>
        <option value="subscription">订阅分组 · 测活后导入</option>
      </select>
    </label>
    {destination === 'subscription' && <input className="input w-full" aria-label="分组名称" placeholder="分组名称（选填）"
      value={name} disabled={busy} maxLength={80} onChange={event => setName(event.target.value)} />}
    {error && <p role="alert" className="text-sm text-warning break-words">{error}</p>}
    {automation.active && automation.phase === 'probe' && <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
      <progress className="min-w-16 flex-1 accent-accent" value={automation.progress.completed} max={Math.max(1, automation.progress.total)} aria-label="测活进度" />
      <span role="status">已测活 {automation.progress.completed}/{automation.progress.total}</span>
      <button type="button" className="btn-ghost btn-sm" onClick={automation.cancel}>停止测活</button>
    </div>}
    <div className="flex justify-end">
      <button type="button" className="btn-primary" disabled={busy} onClick={() => void run()}>
        {busy ? '正在处理…' : '确认导入'}
      </button>
    </div>
    {review.pending && <BookSourceCollisions state={review.pending} onSubmit={review.submit} onCancel={review.cancel} />}
    {result && result.issues.length > 0 && <BookImportResult result={result}
      onClose={() => onDone(`已处理 ${result.imported} 个`)}
      onSubmitted={counts => onDone(`已处理 ${result.imported + counts.subscription + counts.individual} 个`)} />}
  </div>;
}
