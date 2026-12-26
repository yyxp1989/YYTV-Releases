import type { BookSource } from './types';
import { askBookVerification } from './verification-client';
export async function bookCatalogRequest<T>(query: URLSearchParams | import('./types').BookCatalogRef, signal?: AbortSignal): Promise<T> {
  const detail = !(query instanceof URLSearchParams);
  const res = await fetch(`/api/books/catalog${detail ? '' : `?${query}`}`, { ...(detail ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query) } : {}), signal });
  if (res.status === 401 || res.status === 503) window.dispatchEvent(new CustomEvent('libretv:unauthorized', { detail: res.status === 503 ? 'setup' : undefined }));
  const data = await res.json(); if (!res.ok) throw new Error(data.error || '图书推荐暂不可用'); return data as T;
}
export async function bookApi<T>(source: BookSource, action: string, data: Record<string, unknown> = {}, signal?: AbortSignal, options: { verification?: 'wait' | 'defer' | 'silent' } = {}): Promise<T> {
  const body = bookRequestBody(source, action, data);
  const res = await fetch('/api/books', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal });
  if (res.status === 401 || res.status === 503 && !source.shared) window.dispatchEvent(new CustomEvent('libretv:unauthorized', { detail: res.status === 503 ? 'setup' : undefined }));
  const payload = await res.json();
  const interactiveProbe = action === 'probe' && options.verification === 'wait';
  if (payload.challenge && (res.status === 409 || res.ok && interactiveProbe) && options.verification !== 'silent' && typeof window !== 'undefined' && (interactiveProbe || action !== 'probe' && window.location.pathname.startsWith('/library'))) {
    const answer = askBookVerification(payload.challenge, signal);
    // 聚合搜索先释放待验证的并发槽，其他书源继续查询。
    if (options.verification === 'defer') { void answer; throw new Error('此来源待验证码处理，其他来源继续查询'); }
    if (await answer) {
    signal?.throwIfAborted();
    // 验证成功后只重试一次，避免重复弹窗。
    const retry = await fetch('/api/books', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal }), value = await retry.json();
    if (!retry.ok) throw new Error(value.error || '验证后查询失败，请重试'); return value.result as T;
    }
  }
  if (!res.ok) throw new Error(payload.loginRequired ? source.shared ? '此来源需要登录，请在 Mac 的书源管理登录网站' : '此来源需要登录，请在书源管理点击“登录网站”' : payload.error || '书源请求失败');
  return payload.result as T;
}
export function bookRequestBody(source: BookSource, action: string, data: Record<string, unknown>): string {
  return JSON.stringify({ ...data, action, ...(source.shared ? { sourceId: source.id } : { source }) });
}
export const lookupBookApi: typeof bookApi = (source, action, data, signal) => bookApi(source, action, data, signal, { verification: 'defer' });
export async function mapBookSources<T>(sources: BookSource[], fn: (source: BookSource) => Promise<T>, signal: AbortSignal): Promise<{ result: T[]; errors: string[] }> {
  const result: T[] = [], errors: string[] = []; let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(3, sources.length) }, async () => {
    while (cursor < sources.length && !signal.aborted) { const source = sources[cursor++]; try { result.push(await fn(source)); } catch (e) { if (!signal.aborted) errors.push(`${source.bookSourceName}：${e instanceof Error ? e.message : '请求失败'}`); } }
  }));
  signal.throwIfAborted(); return { result, errors };
}
