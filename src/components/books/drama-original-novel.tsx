'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ShortDramaDialog } from '@/components/hongguo-login';
import type { HongguoCard, HongguoOriginalNovel } from '@/lib/hongguo';
import { originalNovelSearchHref, shortDramaDetailHref } from '@/lib/books/original-novel-search';
import { useDramaNovel } from './use-drama-novel';

export function DramaOriginalNovel({ drama, known, ready }: {
  drama: HongguoCard; known?: HongguoOriginalNovel; ready: boolean;
}) {
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const { novel, unbound, candidates, searching, failed, retry, save } = useDramaNovel(drama, known, ready, choosing);
  const apply = (selection: HongguoOriginalNovel | null) => {
    setError('');
    try {
      save(selection);
      setChoosing(false);
    } catch {
      setError('暂时无法保存原著，请重试。');
    }
  };

  if (!drama.seriesId || (!novel && !unbound && !candidates.length && !choosing)) return null;
  return <div className="short-drama-original-novel">
    {novel && <span>
      原著小说 <Link className="book-author-link" href={originalNovelSearchHref(novel, drama.seriesId)}
        title={`在图书馆搜索 ${novel.title}`} prefetch={false} onNavigate={() => {
          const target = shortDramaDetailHref(drama.seriesId);
          if (target) window.history.replaceState(null, '', target);
          try { sessionStorage.removeItem('yytv-library-scroll'); } catch { /* Scroll restoration is optional. */ }
        }}>《{novel.title}》</Link>{novel.author && <> · {novel.author}</>}
    </span>}
    <button type="button" className="btn-ghost" aria-haspopup="dialog" onClick={() => { setError(''); setChoosing(true); }}>
      {novel ? '更换原著' : '选择原著'}
    </button>
    {choosing && <ShortDramaDialog title="选择原著小说" close={() => setChoosing(false)}>
      {novel?.title && <p className="short-drama-subtle">当前原著《{novel.title}》{novel.author && ` · ${novel.author}`}</p>}
      {!!candidates.length && <ul className="short-drama-novel-candidates">
        {candidates.map(candidate => <li key={JSON.stringify([candidate.title, candidate.author])}>
          <button type="button" className="btn-ghost" onClick={() => apply(candidate)}>
            <strong>{candidate.title}</strong>{candidate.author && <small>{candidate.author}</small>}
          </button>
        </li>)}
      </ul>}
      {searching && <p role="status">正在查找原著小说…</p>}
      {failed && <p role="status">暂时无法查找原著。 <button type="button" className="btn-ghost" onClick={() => void retry()}>重新查找</button></p>}
      {!searching && !failed && !candidates.length && <p>暂未找到候选小说。</p>}
      {error && <p role="alert" className="short-drama-dialog-error">{error}</p>}
      {novel && <button type="button" className="btn-ghost" onClick={() => apply(null)}>解绑原著</button>}
    </ShortDramaDialog>}
  </div>;
}
