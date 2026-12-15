import { bookHash } from './sources';
import type { BookSource, BookSourceHealth } from './types';
import { automaticVerificationMessage } from './verification-reason';
export const BOOK_HEALTH_MAX_AGE = 24 * 60 * 60 * 1000;
export const BOOK_HEALTH_LABELS: Record<BookSourceHealth['status'], string> = { ready: '阅读正常', partial: '部分可用', empty: '未找到样本', failed: '检测失败', incompatible: '规则不兼容', access: '访问受限' };
export const BOOK_STAGE_LABELS = { prepare: '规则准备', search: '搜索', explore: '发现栏目', detail: '书籍详情', metadata: '元信息', cover: '封面图片', chapters: '章节目录', content: '正文读取' } as const;
export function bookHealthLabel(health: BookSourceHealth, now = Date.now()): string {
  if (health.verification) return health.verification.expiresAt > now ? '待输入验证码' : '需重新验证';
  return BOOK_HEALTH_LABELS[health.status];
}
export function bookHealthMessage(health: BookSourceHealth): string {
  if (health.verification) return automaticVerificationMessage(health.verification.automatic) + '，点击“输入验证码并继续”；验证成功后自动重测。';
  const message = health.steps.find(step => step.status === 'error')?.message || health.steps.find(step => step.status === 'empty')?.message || '部分功能未通过检测';
  return health.status === 'partial' && health.steps.some(step => step.stage === 'content' && step.status === 'ok') ? `正文可读；${message}` : message;
}
/** User controls do not invalidate a probe; changes to any executable/source rule do. */
export function sourceFingerprint(source: BookSource): string {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, canonical(v)])) : value;
  const fields = ['bookSourceType', 'bookSourceUrl', 'searchUrl', 'exploreUrl', 'header', 'jsLib', 'ruleSearch', 'ruleExplore', 'ruleBookInfo', 'ruleToc', 'ruleContent', 'enabledExplore', 'imageVerification'];
  return bookHash(JSON.stringify(canonical(Object.fromEntries(fields.map(k => [k, source[k]])))));
}
export function currentSourceHealth(source: BookSource, health: BookSourceHealth | undefined): BookSourceHealth | undefined {
  if (!health || health.fingerprint !== sourceFingerprint(source)) return;
  // Old probes treated missing optional metadata as a source problem. Correct the view without rewriting stored records.
  if (health.status === 'partial' && health.steps.some(s => s.stage === 'content' && s.status === 'ok') && !health.steps.some(s => s.status === 'error' || s.status === 'empty' && s.stage !== 'metadata')) return { ...health, status: 'ready', steps: health.steps.map(s => s.stage === 'metadata' && s.status === 'empty' ? { ...s, status: 'skipped', code: undefined } : s) };
  return health;
}
export function sourceHealthStale(health: BookSourceHealth, now = Date.now()): boolean { return now - health.checkedAt > BOOK_HEALTH_MAX_AGE; }
export function preferredBookSources(sources: BookSource[]): BookSource[] { return sources.map((source, order) => ({ source, order })).sort((a, b) => Number(!!b.source.preferred) - Number(!!a.source.preferred) || a.order - b.order).map(v => v.source); }
