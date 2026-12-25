'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { libraryDB } from '@/lib/books/storage';
import { findBookImportCollisions, resolveBookImportCollisions, type BookCollisionChoice, type BookImportCollision, type BookImportReview, type ReviewBookSources } from '@/lib/books/import-collisions';
import type { BookSource } from '@/lib/books/types';

export interface BookCollisionReviewState { incoming: BookSource[]; collisions: BookImportCollision[] }
export function useSourceImportReview() {
  const [pending, setPending] = useState<BookCollisionReviewState | null>(null);
  const waiting = useRef<{ finish: (value?: BookImportReview) => void } | null>(null), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; waiting.current?.finish(); }; }, []);
  const review = useCallback<ReviewBookSources>(async (incoming, signal) => {
    signal?.throwIfAborted();
    const [saved, groups] = await Promise.all([libraryDB.sources.toArray(), libraryDB.sourceGroups.toArray()]);
    if (!mounted.current || signal?.aborted) return;
    const collisions = findBookImportCollisions(incoming, saved, groups);
    if (!collisions.length) return { sources: incoming, reviewed: false };
    if (waiting.current) throw new Error('请先处理当前重复书源');
    return new Promise(resolve => {
      const entry = { finish: (value?: BookImportReview) => {
        if (waiting.current !== entry) return;
        signal?.removeEventListener('abort', cancel); waiting.current = null;
        if (mounted.current) setPending(null); resolve(value);
      } };
      const cancel = () => entry.finish();
      waiting.current = entry; setPending({ incoming, collisions });
      signal?.addEventListener('abort', cancel, { once: true }); if (signal?.aborted) cancel();
    });
  }, []);
  const submit = useCallback(async (choices: Record<string, BookCollisionChoice>) => {
    if (!pending || !waiting.current) return;
    const current = await libraryDB.sources.toArray();
    const sources = resolveBookImportCollisions(pending.incoming, pending.collisions, current, choices);
    waiting.current?.finish({ sources, reviewed: true });
  }, [pending]);
  const cancel = useCallback(() => waiting.current?.finish(), []);
  return { pending, review, submit, cancel };
}
