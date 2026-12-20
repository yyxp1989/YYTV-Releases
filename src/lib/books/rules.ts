import * as cheerio from 'cheerio';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import xpath from 'xpath';
import { JSONPath } from 'jsonpath-plus';
import { newQuickJSAsyncWASMModuleFromVariant, type QuickJSAsyncWASMModule } from 'quickjs-emscripten-core';
import releaseAsyncify from '@jitl/quickjs-wasmfile-release-asyncify';
import type { BookSource } from './types';
import iconv from 'iconv-lite';
import { BookRuleError } from './rule-errors';
import { SCRIPT_HELPERS } from './script-helpers';

export interface RuleContext {
  baseUrl: string;
  source: BookSource;
  key?: string;
  page?: number;
  book?: unknown;
  chapter?: unknown;
  variables: Record<string, string>;
  signal: AbortSignal;
  request: (url: string, options?: unknown) => Promise<string>;
  verify?: (url: string) => Promise<string>;
  cache?: Map<string, { value: unknown; expiresAt: number }>;
}
type Mode = 'elements' | 'text' | 'texts';
const string = (v: unknown): string => typeof v === 'string' ? v : v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v];

/** No host eval: JSONPath script expressions are disabled; Javascript runs in bounded QuickJS. */
export function staticRule(input: unknown, rule: string, mode: Mode): unknown {
  if (!rule) return mode === 'text' ? '' : [];
  if (['text', 'html', 'ownText', 'textNodes', 'href', 'src', 'content', 'alt', 'title', 'value', 'data-src'].includes(rule)) rule = `@${rule}`;
  const jsonRule = rule.startsWith('@json:') || rule.startsWith('$.') || rule.startsWith('$[') || typeof input === 'object';
  if (jsonRule) {
    let json: unknown = input;
    if (typeof input === 'string') { try { json = JSON.parse(input); } catch { return mode === 'text' ? '' : []; } }
    const path = rule.replace(/^@json:/, '');
    const query = path.startsWith('$') ? path : `$.${path}`;
    const filter = /^(.*?)\[\?\(@\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\)\](.*)$/.exec(query);
    let values: unknown[];
    if (filter) {
      const keys = filter[2].split('.');
      if (keys.some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) throw new BookRuleError('unsupported', 'JSONPath 不支持访问原型属性');
      const parents = JSONPath({ path: filter[1] || '$', json: json as object, eval: false }) as unknown[];
      const matches = parents.flatMap(value => Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : []).filter(value => !!keys.reduce<unknown>((v, key) => v && typeof v === 'object' && Object.hasOwn(v, key) ? (v as Record<string, unknown>)[key] : undefined, value));
      values = filter[3] ? JSONPath({ path: '$[*]' + filter[3], json: matches, eval: false }) as unknown[] : matches;
    } else {
      if (query.includes('[?(')) throw new BookRuleError('unsupported', '暂不支持此 JSONPath 脚本筛选；目前支持属性存在性筛选');
      values = JSONPath({ path: query, json: json as object, eval: false }) as unknown[];
    }
    const flattened = values.flat();
    return mode === 'text' ? flattened.map(string).join('\n') : flattened;
  }
  if (rule.startsWith('@xpath:') || rule.startsWith('//') || rule.startsWith('./')) {
    // HTML's implicit XHTML namespace breaks Legado's ordinary //div paths.
    // Normalize malformed HTML first, then parse a namespace-free XML document.
    const $ = cheerio.load(string(input)); $('*').removeAttr('xmlns');
    const doc = new DOMParser({ onError: () => {} }).parseFromString($.xml(), 'application/xml');
    const value = xpath.select(rule.replace(/^@xpath:/, ''), doc as unknown as Node);
    const values = Array.isArray(value) ? value : [value];
    const result = values.map(v => typeof v === 'object' && v !== null ? mode === 'elements' ? new XMLSerializer().serializeToString(v as never) : ('textContent' in v ? v.textContent || '' : string(v)) : string(v));
    return mode === 'text' ? result.join('\n') : result;
  }
  const $ = cheerio.load(string(input), null, false);
  const parts = rule.replace(/^@css:/, '').split('@');
  const attribute = mode === 'elements' ? undefined : parts.length > 1 ? parts.pop()! : 'text';
  let nodes: ReturnType<cheerio.CheerioAPI> = $.root().children();
  let first = true;
  for (let selector of parts.filter(Boolean)) {
    if (selector === ':root') continue;
    const slice = /\[(-?\d*):(-?\d*)\]$/.exec(selector);
    if (slice) selector = selector.slice(0, slice.index);
    const index = /\.(-?\d+)$/.exec(selector);
    if (index) selector = selector.slice(0, index.index);
    selector = selector.replace(/^class\./, '.').replace(/^id\./, '#').replace(/^tag\./, '');
    const byText = selector.startsWith('text.');
    const children = /^children(?:\[(-?\d+)\])?$/.exec(selector);
    if (children) { nodes = nodes.children(); if (children[1] !== undefined) nodes = nodes.eq(Number(children[1])); }
    else if (byText) nodes = nodes.find('a').addBack('a').filter((_, node) => $(node).text().includes(selector.slice(5)));
    else nodes = first ? $(selector) : nodes.find(selector);
    first = false;
    if (index) nodes = nodes.eq(Number(index[1]));
    if (slice) {
      const items = nodes.toArray(), size = items.length, normalize = (n: number) => Math.max(0, Math.min(size - 1, n < 0 ? n + size : n));
      const start = normalize(slice[1] ? Number(slice[1]) : 0), end = normalize(slice[2] ? Number(slice[2]) : size - 1);
      nodes = $(start <= end ? items.slice(start, end + 1) : items.slice(end, start + 1).reverse());
    }
  }
  const values = nodes.toArray().map(node => {
    const n = $(node).clone();
    if (mode === 'elements') return $.html(node);
    if (attribute === 'html') return n.html() || '';
    if (attribute === 'ownText' || attribute === 'textNodes') return n.contents().filter((_, c) => c.type === 'text').map((_, c) => $(c).text()).get().join(attribute === 'textNodes' ? '\n' : '');
    if (attribute === 'text') { n.find('script,style,noscript').remove(); n.find('br').replaceWith('\n'); n.find('p,div').prepend('\n'); return n.text().trim(); }
    return n.attr(attribute || 'text') || '';
  });
  return mode === 'text' ? values.filter(Boolean).join('\n') : values;
}

const idleScriptModules: QuickJSAsyncWASMModule[] = [];
const maxIdleScriptModules = 3;

export async function runBookScript(code: string, input: unknown, ctx: RuleContext, elements = false): Promise<unknown> {
  ctx.signal.throwIfAborted();
  // Asyncify can suspend one call per module. Take an idle module exclusively;
  // a nested host call can always instantiate another one without waiting.
  const wasm = idleScriptModules.pop() ?? await newQuickJSAsyncWASMModuleFromVariant(releaseAsyncify);
  const initialMemory = wasm.getWasmMemory().buffer.byteLength;
  const vm = wasm.newContext();
  let deadline = Date.now() + 1600;
  let hostError: unknown;
  const setString = (name: string, value: string) => vm.newString(value).consume(h => vm.setProp(vm.global, name, h));
  const native = (name: string, fn: (...args: unknown[]) => unknown) => vm.newFunction(name, (...args) => {
    try { const value = fn(...args.map(h => vm.dump(h))); return vm.newString(JSON.stringify(value ?? null)); }
    catch (error) { hostError = error; throw error; }
  }).consume(h => vm.setProp(vm.global, name, h));
  try {
    ctx.signal.throwIfAborted();
    vm.runtime.setMemoryLimit(24 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    vm.runtime.setInterruptHandler(() => ctx.signal.aborted || Date.now() > deadline);
    setString('__input', JSON.stringify(input ?? ''));
    setString('__book', JSON.stringify({ origin: ctx.source.bookSourceUrl, ...(ctx.book && typeof ctx.book === 'object' ? ctx.book : {}) }));
    setString('__chapter', JSON.stringify(ctx.chapter || {}));
    setString('__source', JSON.stringify({ bookSourceName: ctx.source.bookSourceName, bookSourceUrl: ctx.source.bookSourceUrl, bookSourceComment: ctx.source.bookSourceComment, bookSourceGroup: ctx.source.bookSourceGroup }));
    setString('baseUrl', ctx.baseUrl); setString('key', ctx.key || '');
    vm.newNumber(ctx.page || 1).consume(h => vm.setProp(vm.global, 'page', h));
    native('__select', (rule, data, many) => staticRule(data, string(rule), many ? 'texts' : 'text'));
    native('__elements', (rule, data) => staticRule(data, string(rule), 'elements'));
    ctx.cache ||= new Map();
    native('__cache', (action, rawKey, value, seconds) => {
      const key = string(rawKey).slice(0, 100), now = Date.now();
      for (const [name, entry] of ctx.cache!) if (entry.expiresAt <= now) ctx.cache!.delete(name);
      if (action === 'get') return ctx.cache!.get(key)?.value ?? null;
      if (action === 'delete') { ctx.cache!.delete(key); return null; }
      const bytes = Buffer.byteLength(JSON.stringify(value ?? null));
      if (bytes > 4096 || !ctx.cache!.has(key) && ctx.cache!.size >= 64) throw new BookRuleError('limit', '书源脚本缓存超过本次上限');
      ctx.cache!.set(key, { value, expiresAt: now + Math.min(86400, Math.max(1, Number(seconds) || 86400)) * 1000 }); return value;
    });
    native('__base64', (data, decode) => decode ? Buffer.from(string(data), 'base64').toString('utf8') : Buffer.from(string(data), 'utf8').toString('base64'));
    native('__get', key => ctx.variables[string(key)] || '');
    native('__put', (key, value) => { if (Object.keys(ctx.variables).length < 100) ctx.variables[string(key).slice(0, 100)] = string(value).slice(0, 100000); return string(value); });
    native('__encode', (value, charset) => { const encoding = /^(gbk|gb2312)$/i.test(string(charset)) ? 'gbk' : 'utf8'; return [...iconv.encode(string(value).slice(0, 100000), encoding)].map(b => /[A-Za-z0-9_.!~*'()-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : '%' + b.toString(16).padStart(2, '0').toUpperCase()).join(''); });
    let calls = 0;
    vm.newAsyncifiedFunction('__ajax', async (url, options) => {
      if (++calls > 6) throw new Error('书源脚本请求过多');
      const start = Date.now();
      try { return vm.newString(await ctx.request(vm.getString(url), options ? vm.dump(options) : undefined)); }
      catch (error) { hostError = error; throw error; }
      finally { deadline += Date.now() - start; }
    }).consume(h => vm.setProp(vm.global, '__ajax', h));
    vm.newAsyncifiedFunction('__verify', async url => { if (++calls > 6 || !ctx.verify) throw new Error('验证码接口暂不可用'); const start = Date.now(); try { return vm.newString(await ctx.verify(vm.getString(url))); } finally { deadline += Date.now() - start; } }).consume(h => vm.setProp(vm.global, '__verify', h));
    const setup = `var result=JSON.parse(__input), book=JSON.parse(__book), chapter=JSON.parse(__chapter), source=JSON.parse(__source);\nvar java={getString:(r,d)=>JSON.parse(__select(r,d===undefined?result:d,false)),getStringList:(r,d)=>JSON.parse(__select(r,d===undefined?result:d,true)),ajax:(u,o)=>__ajax(u,o),get:(k)=>JSON.parse(__get(k)),put:(k,v)=>JSON.parse(__put(k,v)),base64Decode:(s)=>JSON.parse(__base64(s,true)),base64Encode:(s)=>JSON.parse(__base64(s,false)),encodeURI:(s)=>encodeURIComponent(s),htmlFormat:(s)=>s,log:()=>{}};\nsource.getKey=()=>source.bookSourceUrl; source.getVariable=()=>java.get('sourceVariable'); source.setVariable=(v)=>java.put('sourceVariable',v); String.prototype.equals=function(s){return this.toString()===s}; String.prototype.contains=function(s){return this.includes(s)};`;
    vm.unwrapResult(vm.evalCode(setup)).dispose();
    vm.unwrapResult(vm.evalCode('java.encodeURI=(s,c)=>JSON.parse(__encode(s,c)); java.getVerificationCode=(u)=>__verify(u);')).dispose();
    vm.unwrapResult(vm.evalCode(SCRIPT_HELPERS)).dispose();
    if (elements && Array.isArray(input)) vm.unwrapResult(vm.evalCode('result=__wrapElements(result)')).dispose();
    // Inline libraries execute in the same isolated realm. URL libraries are fetched by the engine first.
    if (ctx.source.jsLib) vm.unwrapResult(await vm.evalCodeAsync(ctx.source.jsLib)).dispose();
    const evaluated = await vm.evalCodeAsync(code);
    if (hostError instanceof Error && 'challenge' in hostError) { if (evaluated.error) evaluated.error.dispose(); else evaluated.value.dispose(); throw hostError; }
    if (evaluated.error) {
      const error = vm.dump(evaluated.error); evaluated.error.dispose();
      if (hostError instanceof Error) throw hostError;
      const message = typeof error?.message === 'string' ? error.message : '未知执行错误';
      const api = /YYTV_UNSUPPORTED_API:([\w.]+)/.exec(message)?.[1];
      if (api) throw new BookRuleError('unsupported', `尚未支持书源接口：${api}`);
      if (/\b(?:org|Packages|android|javax)\b.*not defined/.test(message)) throw new BookRuleError('unsupported', '书源依赖 Android / Java 原生接口，当前未接入');
      throw new BookRuleError(error?.name === 'SyntaxError' ? 'syntax' : /interrupted|memory|stack/i.test(message) ? 'limit' : 'execution', `书源脚本${error?.name === 'SyntaxError' ? '语法错误' : '执行失败'}：${message.slice(0, 180)}`);
    }
    const value = vm.dump(evaluated.value); evaluated.value.dispose();
    if (value === undefined && hostError instanceof Error) throw hostError;
    if (value === undefined || value === '') {
      const missing = vm.unwrapResult(vm.evalCode('__missingCapability')); const api = vm.getString(missing); missing.dispose();
      if (api) throw new BookRuleError('unsupported', `尚未支持书源接口：${api}`);
    }
    const unwrap = (value: unknown): unknown => Array.isArray(value) ? value.map(unwrap) : value && typeof value === 'object' && typeof (value as Record<string, unknown>).__bookHtml === 'string' ? (value as Record<string, unknown>).__bookHtml : value;
    return unwrap(value);
  } finally {
    vm.dispose();
    // WASM memory cannot shrink. Drop modules that grew to handle a large script.
    if (idleScriptModules.length < maxIdleScriptModules && wasm.getWasmMemory().buffer.byteLength === initialMemory) {
      idleScriptModules.push(wasm);
    }
  }
}

export async function evaluateRule(input: unknown, rawRule: unknown, mode: Mode, ctx: RuleContext): Promise<unknown> {
  if (typeof rawRule !== 'string' || !rawRule.trim()) return mode === 'text' ? '' : [];
  const rule = rawRule.trim().replace(/^@@/, '');
  const stored = /^@get:\{([^}]+)\}$/.exec(rule);
  if (stored) return ctx.variables[stored[1]] || '';
  if (/^<js>/i.test(rule)) {
    const end = rule.toLowerCase().indexOf('</js>'); if (end < 0) throw new BookRuleError('syntax', '书源 JS 规则缺少结束标记');
    const value = await runBookScript(rule.slice(4, end), input, ctx, mode === 'elements'), remaining = rule.slice(end + 5).trim();
    return remaining ? evaluateRule(value, remaining, mode, ctx) : value;
  }
  const block = rule.toLowerCase().indexOf('<js>');
  if (block > 0) return evaluateRule(await evaluateRule(input, rule.slice(0, block), mode, ctx), rule.slice(block), mode, ctx);
  if (/^@?js:/i.test(rule)) return runBookScript(rule.replace(/^@?js:/i, ''), input, ctx, mode === 'elements');
  if (rule.includes('{{')) {
    const jsAt = rule.indexOf('@js:'), template = jsAt < 0 ? rule : rule.slice(0, jsAt);
    let value = template;
    for (const match of template.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
      const expression = match[1].trim();
      value = value.replace(match[0], string(expression.startsWith('$') ? staticRule(input, expression, 'text') : await runBookScript(expression, input, ctx)));
    }
    return jsAt < 0 ? value : runBookScript(rule.slice(jsAt + 4), value, ctx);
  }
  const jsAt = rule.indexOf('@js:');
  if (jsAt >= 0) return runBookScript(rule.slice(jsAt + 4), await evaluateRule(input, rule.slice(0, jsAt), mode, ctx), ctx, mode === 'elements');
  // Replacement expressions may themselves contain || or && (e.g. [\||<]).
  // Split only the selector before evaluating fallback/merge operators.
  const [selection, pattern, replacement = '', firstMatch] = rule.split('##');
  if (pattern !== undefined) {
    const value = selection ? await evaluateRule(input, selection, mode, ctx) : input;
    if (!pattern) return value;
    const expression = firstMatch === '#' ? `(()=>{const r=new RegExp(${JSON.stringify(pattern)});const m=String(v).match(r);return m?m[0].replace(r,${JSON.stringify(replacement)}):''})()` : `String(v).replace(new RegExp(${JSON.stringify(pattern)},'g'),${JSON.stringify(replacement)})`;
    return runBookScript(`(Array.isArray(result)?result:[result]).map(v=>${expression})${mode === 'text' ? ".join('\\n')" : ''}`, value, ctx);
  }
  for (const operator of ['||', '&&']) if (rule.includes(operator)) {
    const values: unknown[] = [];
    for (const part of rule.split(operator)) { const value = await evaluateRule(input, part, mode, ctx); if (operator === '||' && list(value).length) return value; values.push(...list(value)); }
    return mode === 'text' ? values.map(string).join('\n') : values;
  }
  if (rule.startsWith('@regex:')) {
    return runBookScript(`Array.from(String(result).matchAll(new RegExp(${JSON.stringify(rule.slice(7))},'g')),m=>m[1]||m[0])${mode === 'text' ? ".join('\\n')" : ''}`, input, ctx);
  }
  return staticRule(input, rule, mode);
}
export const ruleString = async (input: unknown, rule: unknown, ctx: RuleContext): Promise<string> => string(await evaluateRule(input, rule, 'text', ctx)).trim();
export const ruleElements = async (input: unknown, rule: unknown, ctx: RuleContext): Promise<unknown[]> => list(await evaluateRule(input, rule, 'elements', ctx));
