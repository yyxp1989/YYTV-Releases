'use client';
import type { BookAutomaticVerification } from './verification-reason';
export interface BookChallengeView { id: string; sourceId: string; sourceName: string; image: string; expiresAt: number; automatic?: BookAutomaticVerification }
export interface VerificationEvent { challenge: BookChallengeView; complete: (ok: boolean) => void }
export function askBookVerification(challenge: BookChallengeView, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const done = (ok: boolean) => { signal?.removeEventListener('abort', aborted); resolve(ok); }, aborted = () => done(false);
    signal?.addEventListener('abort', aborted, { once: true });
    window.dispatchEvent(new CustomEvent<VerificationEvent>('yytv:book-verification', { detail: { challenge, complete: done } }));
  });
}
export async function openBookVerification(sourceId: string) {
  const response = await fetch('/api/books/verification?sourceId=' + encodeURIComponent(sourceId)), data = await response.json();
  if (!response.ok || !data.challenge) throw new Error(data.error || '请先测活此源');
  return askBookVerification(data.challenge);
}
