import * as cheerio from 'cheerio';
import crypto from 'node:crypto';
import iconv from 'iconv-lite';
import { captchaImage } from './captcha-image';
import { recognizeCaptcha } from './captcha-ocr';
import { withBookSession, type BookSession } from './verification-session';
import { recordBookVerification } from './verification-diagnostics';
import type { BookAutomaticFailure, BookAutomaticOutcome, BookAutomaticVerification } from './verification-reason';
import type { BookSource } from './types';
import { object, publicBookUrl } from './sources';
export interface BookChallenge { id: string; sourceId: string; sourceName: string; image: string; expiresAt: number; automatic?: BookAutomaticVerification }
export class BookVerificationRequired extends Error { constructor(readonly challenge: BookChallenge) { super('此书源需要输入图片验证码'); } }
interface Config { imageUrl: string; field: string; length: number; characters: string; charset: string }
interface Page { content: string; url: string }
export type VerificationTransport = (url: string, options: { method?: string; body?: string; headers?: Record<string, string> }, signal: AbortSignal, image?: boolean) => Promise<Page | Buffer>;
interface Entry { view: BookChallenge; session: BookSession; answer: (code: string, signal: AbortSignal) => Promise<Page>; refresh: (signal: AbortSignal) => Promise<Buffer>; config: Config; attempts: number }
const pending = new Map<string, Entry>();
function prune() { for (const [key, entry] of pending) if (entry.view.expiresAt < Date.now()) pending.delete(key); }
export function verificationConfig(source: BookSource): Config | undefined {
  const value = source.imageVerification; if (!object(value) || value.kind !== 'form') return undefined;
  const imageUrl = publicBookUrl(value.imageUrl, source.bookSourceUrl), field = typeof value.field === 'string' ? value.field : 'yzm', length = Number(value.length || 4), characters = typeof value.characters === 'string' ? value.characters : '0123456789';
  if (!imageUrl || new URL(imageUrl).origin !== new URL(source.bookSourceUrl).origin || !/^[\w-]{1,40}$/.test(field) || !Number.isInteger(length) || length < 2 || length > 8 || !/^[0-9A-Za-z]{1,62}$/.test(characters)) throw new Error('图片验证码配置无效');
  return { imageUrl, field, length, characters, charset: value.charset === 'gbk' || value.charset === 'gb2312' ? 'gbk' : 'utf8' };
}
export function captchaForm(page: Page, config: Config) {
  const $ = cheerio.load(page.content), field = $(`input[name="${config.field}"]`).first(), form = field.closest('form');
  if (!form.length || form.find('input[type=password]').length) return undefined;
  const action = publicBookUrl(form.attr('action') || page.url, page.url);
  if (!action || new URL(action).origin !== new URL(page.url).origin || new URL(action).origin !== new URL(config.imageUrl).origin) throw new Error('验证码提交地址必须属于同一站点');
  const fields: Record<string, string> = {};
  form.find('input[name]').each((_, el) => { const name = $(el).attr('name')!, type = ($(el).attr('type') || '').toLowerCase(); if (name !== config.field && !['password', 'file', 'checkbox', 'radio'].includes(type)) fields[name] = ($(el).attr('value') || '').slice(0, 2000); });
  if (Object.keys(fields).length > 40) throw new Error('验证码表单过大');
  return { action, fields };
}
function bodyFor(fields: Record<string, string>, charset: string) { const encode = (s: string) => [...iconv.encode(s, charset)].map(b => b >= 48 && b <= 57 || b >= 65 && b <= 90 || b >= 97 && b <= 122 || [45, 46, 95, 126].includes(b) ? String.fromCharCode(b) : '%' + b.toString(16).padStart(2, '0').toUpperCase()).join(''); return Object.entries(fields).map(([k, v]) => encode(k) + '=' + encode(v)).join('&'); }
export function pendingBookChallenge(session: BookSession) { prune(); return [...pending.values()].find(entry => entry.session === session)?.view; }
export function challengeForSource(sourceId: string) { prune(); return [...pending.values()].find(entry => entry.view.sourceId === sourceId)?.view; }
async function createChallenge(source: BookSource, session: BookSession, png: Buffer, config: Config, answer: Entry['answer'], refresh: Entry['refresh'], automatic: BookAutomaticVerification, attempts = 0) {
  prune(); for (const [key, entry] of pending) if (entry.session === session) pending.delete(key);
  if (pending.size >= 24) throw new Error('待处理验证码较多，请稍后重试');
  const view = { id: crypto.randomBytes(24).toString('hex'), sourceId: source.id, sourceName: source.bookSourceName, image: 'data:image/png;base64,' + png.toString('base64'), expiresAt: Date.now() + 120000, automatic };
  pending.set(view.id, { view, session, answer, refresh, config, attempts }); return view;
}
export async function handleBookVerification(source: BookSource, session: BookSession, initial: Page, transport: VerificationTransport, signal: AbortSignal) {
  const config = verificationConfig(source); if (!config) return initial;
  let page = initial, form = captchaForm(page, config); if (!form) return page;
  const refresh = async (active: AbortSignal) => (await captchaImage(await transport(config.imageUrl, {}, active, true) as Buffer)).png;
  const submit = async (code: string, active: AbortSignal) => {
    const current = captchaForm(page, config); if (!current) throw new Error('验证码已过期，请重新查询');
    page = await transport(current.action, { method: 'POST', body: bodyFor({ ...current.fields, [config.field]: code }, config.charset), headers: { Referer: page.url, 'Content-Type': `application/x-www-form-urlencoded; charset=${config.charset}` } }, active) as Page;
    return page;
  };
  const results: BookAutomaticOutcome[] = []; let png!: Buffer, reason: BookAutomaticFailure = 'unrecognized';
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted(); png = await refresh(signal); let code = '';
    try { code = await recognizeCaptcha(png, config.length, config.characters, signal); }
    catch { signal.throwIfAborted(); reason = 'model-error'; results.push(reason); break; }
    signal.throwIfAborted();
    if (code.length !== config.length || [...code].some(c => !config.characters.includes(c))) { reason = 'unrecognized'; results.push(reason); continue; }
    page = await submit(code, signal); signal.throwIfAborted(); form = captchaForm(page, config);
    if (!form && !/验证码.{0,12}(?:错误|有误|失败)|验证失败/.test(page.content)) { results.push('accepted'); await recordBookVerification(session, results); signal.throwIfAborted(); return page; }
    reason = 'rejected'; results.push(reason);
  }
  await recordBookVerification(session, results); signal.throwIfAborted();
  // A rejected POST can invalidate its image; an unread image is still usable by the user.
  if (reason === 'rejected') png = await refresh(signal);
  signal.throwIfAborted();
  throw new BookVerificationRequired(await createChallenge(source, session, png, config, submit, refresh, { reason, attempts: results.length }));
}
export async function answerBookChallenge(id: string, code: string, signal: AbortSignal) {
  prune(); const entry = pending.get(id); if (!entry) throw new Error('验证码已过期，请重新查询');
  return withBookSession(entry.session, signal, async () => {
    if (pending.get(id) !== entry) throw new Error('验证码已更新，请重新输入');
    if (code.length !== entry.config.length || [...code].some(c => !entry.config.characters.includes(c))) throw new Error('验证码格式不正确');
    const page = await entry.answer(code, signal);
    if (pending.get(id) !== entry || entry.view.expiresAt < Date.now()) throw new Error('验证码操作已取消或过期');
    if (!captchaForm(page, entry.config) && !/验证码.{0,12}(?:错误|有误|失败)|验证失败/.test(page.content)) { pending.delete(id); return { verified: true, sourceId: entry.view.sourceId }; }
    if (++entry.attempts >= 4) { pending.delete(id); throw new Error('验证码多次未通过，请稍后重新查询'); }
    const png = await entry.refresh(signal); pending.delete(id);
    const next = { ...entry, view: { ...entry.view, id: crypto.randomBytes(24).toString('hex'), image: 'data:image/png;base64,' + png.toString('base64'), expiresAt: Date.now() + 120000 } };
    pending.set(next.view.id, next); throw new BookVerificationRequired(next.view);
  });
}
export function cancelBookChallenge(id: string) { pending.delete(id); }
