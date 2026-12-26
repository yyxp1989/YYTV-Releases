import { isComicSource } from './comics';
import { BookEngine } from './engine';
import { sourceFingerprint } from './source-health';
import { fetchUpstreamWithMeta } from '@/lib/fetch-utils';
import { BookVerificationRequired, type BookChallenge } from './verification';
import { automaticVerificationMessage } from './verification-reason';
import { BookRuleError } from './rule-errors';
import type { BookSource, BookProbeCode, BookProbeStage, BookProbeStep, BookSourceHealth, LibraryBook, BookChapter } from './types';

export function bookProbeError(error: unknown): { code: BookProbeCode; message: string } {
  if (error instanceof BookVerificationRequired) return { code: 'verification', message: automaticVerificationMessage(error.challenge.automatic) + '，请输入图片验证码后继续检测' };
  if (error instanceof BookRuleError) return { code: error.code, message: error.message.replace(/https?:\/\/[^\s]+/g, '[来源地址]').slice(0, 220) };
  const message = error instanceof Error ? error.message : '书源请求失败';
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
  const detail = `${message} ${cause}`;
  if (/timeout|timed out|超时|abort/i.test(detail)) return { code: 'timeout', message: '请求超时，可稍后重试' };
  if (/^正文为空|^未解析到章节/.test(message)) return { code: 'empty', message: '未解析到阅读样本，请检查规则或来源的登录要求' };
  if (/\b401\b|需要登录|未登录|登录已过期|cookie.{0,30}(?:缺失|过期|无效)|(?:缺少|需要|有效的).{0,20}cookie/i.test(detail)) return { code: 'login', message: '来源要求登录或有效的 Cookie' };
  if (/\b429\b/.test(detail)) return { code: 'rate_limit', message: '来源限制了请求频率，请稍后重试' };
  if (/验证码|captcha|cloudflare|challenge|人机验证/i.test(detail)) return { code: 'verification', message: '来源要求验证码或人机验证' };
  if (/\b403\b/.test(detail)) return { code: 'challenge', message: '来源拒绝访问（HTTP 403），需检查权限或访问限制' };
  if (/目标.*拒绝|私有|保留网络|允许范围|地址无效/i.test(detail)) return { code: 'blocked', message: '目标地址未通过安全检查' };
  if (/HTTP\s*\d+/i.test(detail)) return { code: 'http', message: /HTTP\s*\d+/i.exec(detail)?.[0] || '来源返回错误' };
  if (/尚不支持|不支持|不兼容|Unknown pseudo-class|Eval .*prevented/i.test(detail)) return { code: 'unsupported', message: message.replace(/https?:\/\/[^\s]+/g, '[来源地址]').slice(0, 220) };
  if (/SyntaxError|unexpected (?:token|end|character)|请求参数|规则.*解析|XPath|selector|JSONPath/i.test(detail)) return { code: 'syntax', message: '书源规则格式或语法错误，请更新来源规则' };
  if (/脚本|JavaScript|not defined|not a function/i.test(detail)) return { code: 'execution', message: '书源脚本执行失败，请更新来源规则' };
  if (/certificate|TLS|SSL|cert_/i.test(detail)) return { code: 'tls', message: '来源证书或 TLS 连接异常' };
  if (/ENOTFOUND|EAI_|DNS/i.test(detail)) return { code: 'dns', message: '域名无法解析' };
  if (/fetch failed|ECONN|ENET|EHOST|UND_ERR|socket|terminated|other side closed|network/i.test(detail)) return { code: 'network', message: '连接来源失败' };
  if (/未解析|为空|没有.*规则|未找到/i.test(detail)) return { code: 'rule', message: message.slice(0, 180) };
  return { code: 'rule', message: message.replace(/https?:\/\/[^\s]+/g, '[来源地址]').slice(0, 180) };
}
interface ProbeEngine {
  prepare(): Promise<void>;
  categories(): ReturnType<BookEngine['categories']>;
  books: BookEngine['books'];
  detail: BookEngine['detail'];
  chapters: BookEngine['chapters'];
  content: BookEngine['content'];
  images?: BookEngine['images'];
  image?: BookEngine['image'];
}
export async function probeBookCover(url: string, source: BookSource, signal: AbortSignal): Promise<boolean> {
  const { res } = await fetchUpstreamWithMeta(url, { timeoutMs: 8000, signal, headers: { 'User-Agent': 'Mozilla/5.0', Referer: source.bookSourceUrl } });
  try {
    if (!res.ok) throw new Error(`封面 HTTP ${res.status}`);
    if (!/^image\/(?:jpeg|png|webp|gif|avif)(?:;|$)/i.test(res.headers.get('content-type') || '')) return false;
    if (Number(res.headers.get('content-length')) > 3 * 1024 * 1024) return false;
    const reader = res.body?.getReader(); if (!reader) return false;
    try { let bytes = 0; while (true) { const part = await reader.read(); if (part.done) return bytes > 0; bytes += part.value.length; if (bytes > 3 * 1024 * 1024) return false; } } finally { await reader.cancel().catch(() => {}); }
  } finally { await res.body?.cancel().catch(() => {}); }
}
export function pendingVerificationHealth(source: BookSource, challenge: BookChallenge): BookSourceHealth {
  return { sourceId: source.id, fingerprint: sourceFingerprint(source), status: 'access', checkedAt: Date.now(), ms: 0, verification: { expiresAt: challenge.expiresAt, ...(challenge.automatic ? { automatic: challenge.automatic } : {}) }, steps: [{ stage: 'prepare', status: 'error', ms: 0, code: 'verification', message: automaticVerificationMessage(challenge.automatic) + '，请输入图片验证码后继续检测' }] };
}
/** Checks one book chain without changing the shelf or progress; verification sessions may be saved. */
export async function probeBookSource(source: BookSource, signal: AbortSignal, keyword = '', instance?: ProbeEngine, coverTest = probeBookCover): Promise<BookSourceHealth> {
  const start = Date.now(), steps: BookProbeStep[] = [];
  const effectiveKeyword = keyword.trim().slice(0, 100) || (typeof source.ruleSearch?.checkKeyWord === 'string' ? source.ruleSearch.checkKeyWord.trim().slice(0, 100) : '') || (isComicSource(source) ? '海贼王' : '三体');
  const engine = instance || new BookEngine({ ...source }, signal, effectiveKeyword);
  const report: BookSourceHealth = { sourceId: source.id, fingerprint: sourceFingerprint(source), status: 'failed', checkedAt: start, ms: 0, steps };
  const run = async <T>(stage: BookProbeStage, action: () => Promise<T>, summary: (value: T) => string, empty?: (value: T) => boolean): Promise<T | undefined> => {
    signal.throwIfAborted(); const at = Date.now();
    try {
      const value = await action(); signal.throwIfAborted();
      steps.push({ stage, status: empty?.(value) ? 'empty' : 'ok', ms: Date.now() - at, message: summary(value), ...(empty?.(value) ? { code: 'empty' as const } : {}) }); return value;
    } catch (error) {
      // Cancellation must leave the previous stored result unchanged.
      if (signal.aborted && signal.reason?.name !== 'TimeoutError') throw signal.reason || error;
      if (error instanceof BookVerificationRequired) report.verification = { expiresAt: error.challenge.expiresAt, ...(error.challenge.automatic ? { automatic: error.challenge.automatic } : {}) };
      const failure = bookProbeError(signal.aborted ? signal.reason : error);
      steps.push({ stage, status: 'error', ms: Date.now() - at, ...failure }); return undefined;
    }
  };
  const finish = () => {
    const failures = steps.filter(s => s.status === 'error');
    if (steps.some(s => s.stage === 'content' && s.status === 'ok')) report.status = failures.length || steps.some(s => s.status === 'empty' && s.stage !== 'metadata') ? 'partial' : 'ready';
    else if (failures.some(s => ['challenge', 'login', 'verification', 'rate_limit'].includes(s.code || ''))) report.status = 'access';
    else if (failures.some(s => s.code === 'unsupported')) report.status = 'incompatible';
    else report.status = failures.some(s => s.code !== 'empty') ? 'failed' : 'empty';
    report.ms = Date.now() - start; report.checkedAt = Date.now(); return report;
  };
  await run('prepare', () => engine.prepare(), () => '规则已准备');
  if (steps.at(-1)?.status === 'error') return finish();
  let found: LibraryBook[] = [];
  if (source.searchUrl && source.ruleSearch?.bookList) found = await run('search', () => engine.books('search'), rows => rows.length ? `解析到 ${rows.length} 本书籍` : '关键词未匹配到书籍', rows => !rows.length) || [];
  else steps.push({ stage: 'search', status: 'skipped', ms: 0, message: '来源未提供搜索规则' });
  if (!found.length && !signal.aborted && !report.verification && source.exploreUrl && source.enabledExplore !== false) {
    found = await run('explore', async () => { const categories = await engine.categories(); return categories[0] ? engine.books('explore', categories[0].url) : []; }, rows => rows.length ? `解析到 ${rows.length} 本推荐书籍` : '来源未提供可用的发现样本', rows => !rows.length) || [];
  }
  if (!found.length || signal.aborted) return finish();
  const sample = found[0]; report.bookName = sample.name.slice(0, 100);
  const detail = await run('detail', () => engine.detail(sample), () => '书籍详情已读取');
  if (!detail || signal.aborted) return finish();
  report.metadata = { author: !!detail.author.trim(), cover: !!detail.cover, intro: detail.intro.trim().length >= 10 };
  const missing = [!report.metadata.author ? '作者' : '', !report.metadata.cover ? '封面' : '', !report.metadata.intro ? '简介' : ''].filter(Boolean);
  steps.push({ stage: 'metadata', status: missing.length ? 'skipped' : 'ok', ms: 0, message: missing.length ? `可选资料未提供：${missing.join('、')}，不影响阅读` : '作者、封面和简介齐全' });
  if (detail.cover && !signal.aborted) {
    const reachable = await run('cover', () => coverTest(detail.cover, source, signal), ok => ok ? '封面图片可读取' : '封面地址未返回有效图片', ok => !ok);
    report.metadata.coverReachable = reachable === true;
  }
  if (signal.aborted) return finish();
  const chapters = await run<BookChapter[]>('chapters', () => engine.chapters(detail, { firstOnly: true }), rows => rows.length ? '已解析章节样本' : '未解析到目录', rows => !rows.length);
  if (!chapters?.length || signal.aborted) return finish();
  report.chapterCount = chapters.length;
  if (isComicSource(source)) {
    await run('content', async () => {
      if (!engine.images || !engine.image) throw new Error('漫画图片检测不可用');
      const pages = await engine.images(detail, chapters[0], { firstOnly: true });
      if (!pages.length) throw new Error('未解析到漫画图片');
      await engine.image(pages[0]); report.imageCount = pages.length;
      return pages.length;
    }, () => '已读取有效漫画图片样本');
    return finish();
  }
  const body = await run('content', () => engine.content(detail, chapters[0], { firstOnly: true }), content => content.trim().length >= 20 ? `已读取 ${content.trim().length} 个字符` : `正文过短（${content.trim().length} 个字符），未通过检测`, content => content.trim().length < 20);
  if (body) report.characterCount = body.trim().length;
  return finish();
}
