'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BookChallengeView, VerificationEvent } from '@/lib/books/verification-client';
import { automaticVerificationMessage } from '@/lib/books/verification-reason';
import { useToast } from '../toast';
import Image from 'next/image';
import { useQueryClient } from '@tanstack/react-query';
export function BookVerificationDialog() {
  const [queue, setQueue] = useState<BookChallengeView[]>([]), [answer, setAnswer] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null), waiters = useRef(new Map<string, Set<(ok: boolean) => void>>()), request = useRef<AbortController | null>(null);
  const { toast } = useToast(), queryClient = useQueryClient(), current = queue[0];
  const finish = useCallback((sourceId: string, ok: boolean) => { waiters.current.get(sourceId)?.forEach(done => done(ok)); waiters.current.delete(sourceId); setQueue(items => items.filter(item => item.sourceId !== sourceId)); }, []);
  useEffect(() => {
    const handler = (event: Event) => { const { challenge, complete } = (event as CustomEvent<VerificationEvent>).detail; if (!challenge?.id || !/^data:image\/png;base64,/.test(challenge.image)) { complete(false); return; } if (!waiters.current.has(challenge.sourceId)) waiters.current.set(challenge.sourceId, new Set()); waiters.current.get(challenge.sourceId)!.add(complete); setQueue(items => items.some(item => item.sourceId === challenge.sourceId) ? items.map(item => item.sourceId === challenge.sourceId ? challenge : item) : [...items, challenge]); };
    window.addEventListener('yytv:book-verification', handler);
    const waiting = waiters.current;
    return () => { window.removeEventListener('yytv:book-verification', handler); request.current?.abort(); waiting.forEach(callbacks => callbacks.forEach(done => done(false))); waiting.clear(); };
  }, []);
  useEffect(() => {
    setAnswer(''); setError(''); setBusy(false);
    if (current) { if (!dialog.current?.open) dialog.current?.showModal(); input.current?.focus(); }
    else dialog.current?.close();
    return () => request.current?.abort();
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!current) return; const timer = setTimeout(() => { finish(current.sourceId, false); toast('验证码已过期，请重新查询', 'info'); }, Math.max(0, current.expiresAt - Date.now())); return () => clearTimeout(timer); }, [current, finish, toast]);
  const skip = () => { if (!current) return; request.current?.abort(); void fetch('/api/books/verification', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: current.id, cancel: true }) }).catch(() => {}); finish(current.sourceId, false); };
  const submit = async () => {
    if (!current || busy || !answer.trim()) return; const controller = new AbortController(); request.current = controller; setBusy(true); setError('');
    try {
      const response = await fetch('/api/books/verification', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: current.id, answer: answer.trim() }), signal: controller.signal }), data = await response.json();
      if (controller.signal.aborted) return;
      if (data.challenge) { setQueue(items => items.map(item => item.sourceId === current.sourceId ? data.challenge : item)); setError('验证码未通过，已更换图片'); return; }
      if (!response.ok || !data.verified) throw new Error(data.error || '验证未通过');
      finish(current.sourceId, true); window.dispatchEvent(new CustomEvent('yytv:book-verified', { detail: { sourceId: current.sourceId } })); void queryClient.invalidateQueries({ queryKey: ['library-books'] }); toast('验证完成，正在继续查询', 'success');
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '验证失败，请重试'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  };
  return <dialog ref={dialog} role={current ? 'alertdialog' : undefined} aria-labelledby="book-verification-title" aria-describedby="book-verification-description" className="book-verification-dialog" onCancel={event => { event.preventDefault(); skip(); }}>
    {current && <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p className="book-eyebrow">{current.sourceName}</p><h2 id="book-verification-title">输入图片验证码</h2>
      <p id="book-verification-description">{automaticVerificationMessage(current.automatic)}。完成验证后继续查询，其他来源仍会正常查询。</p>
      <Image unoptimized src={current.image} alt="书源图片验证码" width={300} height={90} />
      <label>验证码<input ref={input} className="input" aria-label="图片验证码" autoComplete="off" maxLength={8} value={answer} onChange={event => setAnswer(event.target.value)} disabled={busy} /></label>
      {error && <p role="status" className="book-verification-error">{error}</p>}
      <div className="book-inline-actions"><button type="button" className="btn-ghost" onClick={skip}>暂时跳过</button><button className="btn-primary" disabled={busy || !answer.trim()}>{busy ? '正在验证…' : '验证并继续'}</button></div>
    </form>}
  </dialog>;
}
