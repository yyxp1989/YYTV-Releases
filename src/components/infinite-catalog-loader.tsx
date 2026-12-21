'use client';

import { useCallback, useEffect, useRef } from 'react';

export function InfiniteCatalogLoader({ loading, error, auto, scan = false, compact = false, loadingLabel = '正在加载更多影片…', onLoad }: {
  loading: boolean; error: boolean; auto: boolean; scan?: boolean; compact?: boolean; loadingLabel?: string; onLoad: () => Promise<unknown>;
}) {
  const sentinel = useRef<HTMLDivElement>(null), inFlight = useRef(false), load = useRef(onLoad);
  load.current = onLoad;
  const request = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try { await load.current(); } catch { /* The query exposes its error and retry action. */ } finally { inFlight.current = false; }
  }, []);
  useEffect(() => {
    const element = sentinel.current;
    if (!element || loading || error || !auto) return;
    if (scan) {
      const timer = window.setTimeout(() => void request(), 350);
      return () => window.clearTimeout(timer);
    }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) void request(); }, { rootMargin: '150px' });
    observer.observe(element); return () => observer.disconnect();
  }, [loading, error, auto, scan, request]);
  return <div ref={sentinel} className="infinite-loader" data-catalog-sentinel="true" data-compact={compact || undefined} aria-live="polite">
    {error ? <><p>更多内容暂时无法加载，已显示的影片仍可浏览。</p><button type="button" className="btn-ghost" onClick={() => void request()}>重试加载</button></> : loading || scan ? <span>{loadingLabel}</span> : auto ? (!compact && <span>继续向下浏览</span>) : <><p>当前已加载内容没有匹配项，可调整筛选或继续查找。</p><button type="button" className="btn-ghost" onClick={() => void request()}>继续查找</button></>}
  </div>;
}
