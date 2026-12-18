import type { BookImportIssue, BookSubscriptionImportResult } from './subscription-import';
import { libraryDB, importBookSources, saveSourceHealth } from './storage';

export type BookImportDestination = 'subscription' | 'individual';
export type BookImportReason = 'login' | 'access' | 'timeout' | 'network' | 'incompatible' | 'rule-error' | 'empty' | 'changed';
export const BOOK_IMPORT_REASONS: Record<BookImportReason, { title: string; description: string }> = {
  login: { title: '登录 / Cookie', description: '来源明确要求登录或有效 Cookie，补充登录信息后可复测。' },
  access: { title: '访问受限 / 验证码', description: '来源拒绝访问、限制频率或需要人机验证；403 不代表一定是 Cookie 问题。' },
  timeout: { title: '请求超时', description: '本次未在时限内完成，稍后可能恢复。' },
  network: { title: '网络 / 证书异常', description: '连接、域名解析或证书校验失败，需要检查网络或来源状态。' },
  incompatible: { title: '规则暂不兼容', description: '来源规则包含暂未支持的解析或脚本功能。' },
  'rule-error': { title: '规则格式 / 执行错误', description: '规则语法、网页结构或脚本执行发生错误，需更新规则；执行超限也会列在这里。' },
  empty: { title: '未找到阅读样本', description: '未找到可读章节样本，可能是关键词或规则发生变化。' },
  changed: { title: '配置已变化', description: '检测期间配置被修改或移除；保留用户操作，本次不能提交。' },
};
export function bookImportReason(issue: BookImportIssue): BookImportReason {
  if (issue.conflict) return 'changed';
  const errors = issue.health.steps.filter(s => s.status === 'error');
  if (errors.some(s => s.code === 'login' || s.code !== 'empty' && /\b401\b|需要登录|未登录|Cookie.{0,20}(?:过期|缺失|无效)/i.test(s.message))) return 'login';
  if (errors.some(s => ['challenge', 'verification', 'rate_limit'].includes(s.code || ''))) return 'access';
  if (errors.some(s => s.code === 'timeout' || /超时|timed?\s*out/i.test(s.message))) return 'timeout';
  if (errors.some(s => ['network', 'tls', 'dns', 'http', 'blocked'].includes(s.code || ''))) return 'network';
  if (errors.some(s => s.code === 'unsupported') || issue.health.status === 'incompatible') return 'incompatible';
  if (errors.some(s => ['rule', 'syntax', 'execution', 'limit'].includes(s.code || ''))) return 'rule-error';
  if (issue.health.status === 'access') return 'access';
  return 'empty';
}
export function groupBookImportIssues(issues: BookImportIssue[]) {
  return (Object.keys(BOOK_IMPORT_REASONS) as BookImportReason[]).map(reason => ({ reason, ...BOOK_IMPORT_REASONS[reason], issues: issues.filter(issue => bookImportReason(issue) === reason) })).filter(group => group.issues.length);
}
export function bookImportIssueMessage(issue: BookImportIssue): string {
  const reason = bookImportReason(issue);
  const codes: Record<BookImportReason, string[]> = { login: ['login'], access: ['challenge', 'verification', 'rate_limit'], timeout: ['timeout'], network: ['network', 'tls', 'dns', 'http', 'blocked'], incompatible: ['unsupported'], 'rule-error': ['rule', 'syntax', 'execution', 'limit'], empty: ['empty'], changed: [] };
  return issue.health.steps.find(step => step.status === 'error' && codes[reason].includes(step.code || ''))?.message || issue.health.steps.find(step => step.status === 'empty')?.message || issue.health.steps.find(step => step.status === 'error')?.message || '本次未取得可读样本';
}
export function defaultBookImportDestination(issue: BookImportIssue): BookImportDestination { return bookImportReason(issue) === 'login' ? 'subscription' : 'individual'; }
export function bookImportLoginHint(issue: BookImportIssue): boolean { return bookImportReason(issue) !== 'login' && typeof issue.source.bookSourceComment === 'string' && /登录|cookie/i.test(issue.source.bookSourceComment); }
export interface BookImportSubmission { subscription: number; individual: number }
/** Applies the user's complete batch once; no checkbox or destination change writes configuration. */
export async function submitBookImportChoices(result: BookSubscriptionImportResult, choices: Record<string, BookImportDestination>): Promise<BookImportSubmission> {
  if (!Object.keys(choices).length) return { subscription: 0, individual: 0 };
  const known = new Map(result.issues.map(issue => [issue.source.id, issue]));
  for (const [id, target] of Object.entries(choices)) if (!known.has(id) || known.get(id)!.conflict || !['subscription', 'individual'].includes(target)) throw new Error('所选书源状态已变化，请重新检测');
  return libraryDB.transaction('rw', libraryDB.sources, libraryDB.sourceGroups, libraryDB.sourceHealth, async () => {
    const group = await libraryDB.sourceGroups.get(result.groupId);
    const subscriptionIds = Object.keys(choices).filter(id => choices[id] === 'subscription'), individualIds = Object.keys(choices).filter(id => choices[id] === 'individual');
    if (subscriptionIds.length && group?.kind !== 'subscription') throw new Error('订阅分组已移除，请重新添加订阅');
    const rows = [];
    for (const id of Object.keys(choices)) {
      const issue = known.get(id)!, current = await libraryDB.sources.get(id);
      if (issue.existing && !current) throw new Error('部分书源已被移除，请重新检测后提交');
      rows.push(current || { ...issue.source, enabled: false });
    }
    await libraryDB.sources.bulkPut(rows);
    await importBookSources(rows.filter(s => choices[s.id] === 'individual'), true);
    if (group?.kind === 'subscription') {
      const manual = new Set(individualIds), subscribed = new Set(subscriptionIds);
      await libraryDB.sourceGroups.update(group.id, {
        sourceIds: [...new Set([...group.sourceIds, ...subscriptionIds])].filter(id => !manual.has(id)),
        excludedSourceIds: (group.excludedSourceIds || []).filter(id => !manual.has(id) && !subscribed.has(id)),
        acceptedSourceIds: [...new Set([...(group.acceptedSourceIds || []), ...subscriptionIds])].filter(id => !manual.has(id)),
        updatedAt: Date.now(),
      });
    }
    for (const id of Object.keys(choices)) { const issue = known.get(id)!; await saveSourceHealth(issue.source, issue.health); }
    return { subscription: subscriptionIds.length, individual: individualIds.length };
  });
}
