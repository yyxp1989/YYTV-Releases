'use client';
import type { CatalogLookupProgress } from '@/lib/books/catalog-lookup';
import { Icon } from '../icon';
const labels = { queued: '等待查询', search: '正在搜索', detail: '核对书籍资料', chapters: '读取章节目录', done: '已查询' };
function resultLabel(source: CatalogLookupProgress['sources'][number]) {
  if (source.stage !== 'done') return labels[source.stage];
  if (source.status === 'timeout') return '查询超时';
  if (source.status === 'failed') return '暂未完成';
  return source.count ? `找到 ${source.count} 个阅读版本` : '未找到匹配版本';
}
export function BookLookupProgress({ progress }: { progress?: CatalogLookupProgress | null }) {
  if (!progress) return <p role="status" className="book-muted">正在准备查询书源…</p>;
  const active = progress.sources.filter(s => s.stage !== 'queued' && s.stage !== 'done');
  return <section className="book-lookup-progress" aria-label="查找书源进度"><div role="status" aria-live="polite"><strong>正在查找阅读版本 · 已查询 {progress.completed} / {progress.total} 个书源</strong><progress aria-label="已查询书源" value={progress.completed} max={Math.max(1, progress.total)} /><p>{active.length ? active.map(s => `${s.sourceName} · ${labels[s.stage]}`).join('；') : progress.completed === progress.total ? '查询完成，正在整理结果…' : '正在开始下一批查询…'}</p></div><details><summary>查看书源查询状态</summary><ul>{progress.sources.map(source => <li key={source.sourceId} className={source.stage === 'done' ? 'is-done' : ''}><span>{source.stage === 'done' ? <Icon name={source.status === 'failed' || source.status === 'timeout' ? 'alert' : 'check'} /> : <span className={source.stage === 'queued' ? 'book-lookup-dot' : 'book-lookup-dot is-active'} />}{source.sourceName}</span><small>{resultLabel(source)}</small></li>)}</ul></details></section>;
}
