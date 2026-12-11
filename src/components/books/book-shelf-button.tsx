'use client';
import { useReadingActions } from './use-reading-library';
import { useState } from 'react';
import { Icon } from '../icon';
import { useToast } from '../toast';
import type { LibraryBook } from '@/lib/books/types';
export function BookShelfButton({ book, onShelf, className = 'btn-ghost', iconOnly = false }: { book: LibraryBook; onShelf?: boolean; className?: string; iconOnly?: boolean }) {
  const { shelf } = useReadingActions();
  const [busy, setBusy] = useState(false), { toast } = useToast(), label = onShelf ? '移出书架' : '加入书架';
  return <button type="button" className={className} disabled={busy} aria-pressed={!!onShelf} aria-label={`${label} ${book.name}`} title={label} onClick={e => { e.stopPropagation(); setBusy(true); void shelf(book, !onShelf).then(() => toast(onShelf ? '已移出书架，阅读记录保留' : '已加入书架', 'success')).catch(() => toast('书架保存失败，请重试', 'error')).finally(() => setBusy(false)); }}><Icon name="bookshelf" />{!iconOnly && <span>{busy ? '正在保存…' : onShelf ? '已在书架' : '加入书架'}</span>}</button>;
}
