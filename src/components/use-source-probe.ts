'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/client-api';
import { sourceCheckPassed } from '@/lib/source-check-quality';
import { sourceCheckFingerprint } from '@/lib/source-policy';
import type { SourceCheckRecord, SourceCheckResult, SourceCheckTarget } from '@/lib/types';

const CONCURRENCY = 4;
interface SourceProbeProgress { done: number; total: number; passed: number; }

export function useSourceProbe() {
  const [progress, setProgress] = useState<SourceProbeProgress | null>(null);
  const [checking, setChecking] = useState<ReadonlySet<string>>(() => new Set());
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);

  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setProgress(null);
    setChecking(new Set());
  }, []);

  const probe = useCallback(async <T extends SourceCheckTarget & { key: string }>(
    sources: T[], record: (source: T, result: SourceCheckRecord) => void,
  ) => {
    if (active.current || sources.length === 0) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const summary = { done: 0, total: sources.length, passed: 0 };
    const running = new Set<string>();
    setProgress({ ...summary });
    let cursor = 0;

    const worker = async () => {
      while (!signal.aborted && cursor < sources.length) {
        const source = sources[cursor++];
        running.add(source.key);
        setChecking(new Set(running));
        let result: SourceCheckResult;
        try {
          const { name, url, detail, scope, hg, isAdult } = source;
          result = await api.testSource({ name, url, detail, scope, hg, isAdult }, signal);
        } catch {
          result = { status: 'inconclusive', ms: 0, error: '检测请求未完成，可重试' };
        }
        if (signal.aborted) return;
        running.delete(source.key);
        setChecking(new Set(running));
        record(source, { ...result, checkedAt: Date.now(), fingerprint: sourceCheckFingerprint({ ...source, hg: result.hg ?? source.hg }) });
        summary.done++;
        if (sourceCheckPassed(result)) summary.passed++;
        setProgress({ ...summary });
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, sources.length) }, worker));
      if (!signal.aborted) return summary;
    } finally {
      if (active.current === controller) {
        active.current = null;
        setProgress(null);
      }
    }
  }, []);

  return { progress, checking, probe, cancel };
}
