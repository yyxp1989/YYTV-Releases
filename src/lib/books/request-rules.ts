import JSON5 from 'json5';
import iconv from 'iconv-lite';
import { runBookScript, type RuleContext } from './rules';
import { BookRuleError } from './rule-errors';

export function encodeBookKeyword(value: string, charset = 'utf8'): string {
  if (!/^(gbk|gb2312)$/i.test(charset)) return encodeURIComponent(value);
  return [...iconv.encode(value, 'gbk')].map(byte => /[A-Za-z0-9_.!~*'()-]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : '%' + byte.toString(16).padStart(2, '0').toUpperCase()).join('');
}
/** Templates may contain their own quotes. Parse the request structure before
 * evaluating expressions, rather than inserting unescaped text into JSON. */
export function parseBookRequestOptions(text: string): Record<string, unknown> {
  const expressions: string[] = []; let masked = '', quote = '', escaped = false;
  for (let at = 0; at < text.length; at++) {
    if (text.startsWith('{{', at)) {
      const end = text.indexOf('}}', at + 2); if (end < 0) throw new BookRuleError('syntax', 'URL 请求模板缺少结束标记');
      const token = '__YYTV_TEMPLATE_' + expressions.length + '__'; expressions.push(text.slice(at, end + 2));
      masked += quote ? token : JSON.stringify(token); at = end + 1; continue;
    }
    const char = text[at]; masked += char;
    if (escaped) { escaped = false; continue; }
    if (quote && char === '\\') { escaped = true; continue; }
    if (quote && char === quote) quote = ''; else if (!quote && (char === '"' || char === "'")) quote = char;
  }
  let parsed: unknown;
  try { parsed = JSON5.parse(masked); } catch { throw new BookRuleError('syntax', '书源 URL 请求参数格式错误（JSON / JSON5）'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new BookRuleError('syntax', '书源 URL 请求参数必须为对象');
  const restore = (value: unknown): unknown => typeof value === 'string' ? value.replace(/__YYTV_TEMPLATE_(\d+)__/g, (token, index) => expressions[Number(index)] || token) : Array.isArray(value) ? value.map(restore) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restore(item)])) : value;
  return restore(parsed) as Record<string, unknown>;
}
export async function requestRuleUrl(raw: string, ctx: RuleContext): Promise<string> {
  raw = raw.trim();
  if (/^@?js:/i.test(raw)) return String(await runBookScript(raw.replace(/^@?js:/i, ''), '', ctx) ?? '');
  if (/^<js>/i.test(raw)) {
    const end = raw.toLowerCase().indexOf('</js>'); if (end < 0) throw new BookRuleError('syntax', 'URL 脚本缺少结束标记');
    const value = await runBookScript(raw.slice(4, end), '', ctx), rest = raw.slice(end + 5).trim();
    return rest || String(value ?? '');
  }
  const tail = /\r?\n\s*@js:/i.exec(raw);
  return tail ? String(await runBookScript(raw.slice(tail.index + tail[0].length), raw.slice(0, tail.index), ctx) ?? '') : raw;
}
