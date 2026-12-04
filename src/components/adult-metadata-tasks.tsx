'use client';

import { useEffect, useRef } from 'react';
import type { useAdultMetadata } from './use-adult-metadata';

export function AdultMetadataTasks({ metadata, loadingCatalog, automatic, disabled }: {
  metadata: ReturnType<typeof useAdultMetadata>; loadingCatalog: boolean; automatic: boolean; disabled: boolean;
}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const pinned = useRef(false);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const details = disclosure.current;
      if (details?.open && !details.contains(event.target as Node)) {
        details.open = false;
        pinned.current = false;
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);

  const { snapshot, batch, batchMessage, storageUnavailable } = metadata;
  const active = snapshot?.active ?? [];
  const waiting = snapshot?.waiting ?? [];
  const pending = waiting.length + active.length;
  const visibleTasks = [...active, ...waiting.slice(0, 16)];
  const waitingForLogin = snapshot?.javDbLoginPaused && waiting.some(task => task.requiresJavDb);
  const limitedUntil = snapshot?.javDbRetryAt;
  const taskStatus = (job: typeof visibleTasks[number], index: number) => {
    if (index < active.length) return job.kind === 'tags' ? '补充标签' : job.kind === 'replace' ? '替换中' : '补全中';
    if (job.requiresJavDb && waitingForLogin) return '等待登录';
    if (job.requiresJavDb && limitedUntil) return '等待解除限流';
    return '等待';
  };
  const status = storageUnavailable ? '暂时无法读取补全记录'
    : batch !== undefined ? `正在选取片目 · ${batch} / 500`
    : !active.length && waitingForLogin ? '等待 JavDB 登录'
    : !active.length && limitedUntil ? '等待 JavDB 解除限流'
    : pending ? '正在补全' : loadingCatalog && automatic ? '正在读取源库…' : '暂无待补全片目';
  const canCancel = !!pending || batch !== undefined;

  return <details className="adult-metadata-tasks" ref={disclosure} onPointerLeave={event => {
    if (event.pointerType === 'mouse' && !pinned.current) event.currentTarget.open = false;
  }} onKeyDown={event => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return;
    event.preventDefault();
    event.stopPropagation();
    pinned.current = false;
    event.currentTarget.open = false;
    event.currentTarget.querySelector('summary')?.focus();
  }}>
    <summary className="btn-ghost" aria-label={`自动补全，${pending} 项待处理`}
      onPointerEnter={event => { if (event.pointerType === 'mouse' && disclosure.current) disclosure.current.open = true; }}
      onClick={event => {
        event.preventDefault();
        if (!disclosure.current) return;
        pinned.current = !pinned.current;
        disclosure.current.open = pinned.current;
      }}>
      自动补全 <span className="adult-metadata-badge" data-pending={pending > 0 || !!snapshot?.error}>{snapshot?.error ? '!' : pending}</span>
    </summary>
    <section className="adult-metadata-status" aria-label="补全任务">
      <strong role="status">{snapshot?.error ? '补全已停止' : status}</strong>
      {snapshot?.error && <p role="alert">{snapshot.error}</p>}
      <p>优先补全榜单影片，完成后存入片库。</p>
      {waitingForLogin && <p>{metadata.loginAvailable ? '可在 H 设置中登录 JavDB。' : '影片自动补全可在桌面版使用。'}</p>}
      {limitedUntil && <p>JavDB 暂时限制访问，将于 {new Date(limitedUntil).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 后继续。</p>}
      <div className="adult-metadata-counts">
        {(['movie', 'anime'] as const).map(section => {
          const stats = snapshot?.progress[section];
          const queued = waiting.filter(job => job.section === section).length;
          return <div key={section}><b>{section === 'movie' ? '影片' : '动漫'}</b>
            <span>待处理 {queued} · 完成 {stats?.matched ?? 0}{stats?.failed ? ` · 失败 ${stats.failed}` : ''}
              {stats?.unmatched ? ` · 未匹配 ${stats.unmatched}` : ''}</span></div>;
        })}
      </div>
      {!!visibleTasks.length && <ul className="adult-metadata-active" aria-label="待处理片目">
        {visibleTasks.map((job, index) => <li key={job.id}><span>{job.section === 'movie' ? '影片' : '动漫'}</span>
          <span title={job.title}>{job.title}</span><small>{taskStatus(job, index)}</small></li>)}
      </ul>}
      {batchMessage && !snapshot?.error && <p role="status">{batchMessage}</p>}
      <div className="adult-metadata-controls">
        <button type="button" className="btn-primary btn-sm" disabled={disabled || batch !== undefined || !!metadata.clearing}
          onClick={() => void metadata.startBatch()}>一键补全</button>
        <button type="button" className="btn-ghost btn-sm" disabled={!canCancel || !!metadata.clearing}
          onClick={metadata.cancelAll}>取消全部任务</button>
        <button type="button" className="btn-ghost btn-sm" role="switch" aria-label="自动补全"
          aria-checked={automatic && !snapshot?.error} disabled={disabled || !!metadata.clearing}
          onClick={() => void metadata.toggleAutomatic()}>自动补全 · {automatic && !snapshot?.error ? '开启' : '关闭'}</button>
      </div>
    </section>
  </details>;
}
