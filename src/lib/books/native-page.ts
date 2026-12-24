import { nativeVodSocket, usesNativeCms } from '@/lib/cms-service';
import { fetchUpstreamWithMeta, type FetchOptions, type FetchResult } from '@/lib/fetch-utils';
import { fetchNativeBookPage, parseNativeBookPage } from '@/lib/native-upstream';
import type { BookRule } from './types';

type Fields = Record<string, { rule: string; clean?: true }>;
type Values = Record<string, string>;

export interface PagePlan {
  fields: Fields;
  rows?: { rule: string; limit: number; fields: Fields };
  init?: string;
  imageMarkup?: boolean;
}

export interface ParsedPage {
  fields: Values;
  rows: Values[];
  rowInputs?: unknown[];
  initialized?: boolean;
  imageUrls?: string[];
}

export function bookPageFields(rules: BookRule, raw: string[], clean: string[] = []): Fields {
  const fields: Fields = {};
  for (const key of raw) if (typeof rules[key] === 'string') fields[key] = { rule: rules[key] };
  for (const key of clean) if (typeof rules[key] === 'string') fields[key] = { rule: rules[key], clean: true };
  return fields;
}

// Reject complex rules before transmitting the page. The worker validates the
// CSS grammar and can decline any operation without partially applying it.
function isCss(rule: string) {
  return !/(?:<\/?js\b|@?js:|@(?:json|xpath|regex|get|put):|##|\{\{|&&|(?:^|\|\|)\s*(?:\$|\/|\.\/))/i.test(rule);
}

function isJsonInit(rule: string) {
  return /^\s*(?:@@)?(?:@json:|\$[.\[])/.test(rule)
    && !/(?:<\/?js\b|@?js:|##|\{\{|&&|\|\|)/i.test(rule);
}

function hasXPath(rule: string) {
  return /(?:^|\|\||&&)\s*(?:@@)?(?:@xpath:|\/\/|\.\/)/.test(rule);
}

const scriptRule = /(?:<js\b|@js:|^\s*js:)/i;
const standardHeaders = /^(accept|accept-language|referer|user-agent)$/i;
const maxNativePlanBytes = 128 * 1024;

function pageRules(plan: PagePlan) {
  return [plan.init ?? '', plan.rows?.rule ?? '', ...Object.values(plan.fields).map(field => field.rule),
    ...Object.values(plan.rows?.fields ?? {}).map(field => field.rule)];
}

function prefersJsonCompatibility(plan: PagePlan) {
  const fields = Object.values(plan.rows?.fields ?? plan.fields).filter(field => field.rule.trim());
  const scripts = fields.filter(field => scriptRule.test(field.rule)).length;
  // The native worker would return every raw row for the compatibility parser.
  // Keep that work local when scripts account for most of the per-row fields.
  if (plan.rows) return scriptRule.test(plan.rows.rule) || scripts > fields.length / 2;
  return !plan.init && scripts === fields.length;
}

export async function parseBookPage(input: unknown, plan: PagePlan, signal: AbortSignal): Promise<ParsedPage | undefined> {
  if (!usesNativeCms()) return;
  const objectInput = input !== null && typeof input === 'object';
  if (!objectInput && typeof input !== 'string') return;
  const json = objectInput || typeof input === 'string' && /^[\s\uFEFF]*[\[{]/.test(input);
  const rules = pageRules(plan);
  const mode = json ? 'json' : rules.some(hasXPath) ? 'xpath' : 'css';
  if (!plan.init && !plan.rows && !Object.keys(plan.fields).length) return;
  if (mode === 'json') {
    if (process.env.LIBRETV_BOOK_JSON === '0' || plan.init && !isJsonInit(plan.init) || prefersJsonCompatibility(plan)) return;
  } else {
    if (typeof input !== 'string' || !input.includes('<')) return;
    if (mode === 'xpath' ? process.env.LIBRETV_BOOK_XPATH === '0'
      : process.env.LIBRETV_BOOK_CSS === '0' || !rules.every(isCss)) return;
  }
  const payload = mode === 'json' ? { json: typeof input === 'string' ? input : JSON.stringify(input), ...plan, objectInput }
    : { html: input, ...plan };
  try {
    const response = await parseNativeBookPage(mode, JSON.stringify(payload), AbortSignal.any([signal, AbortSignal.timeout(5000)]));
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return;
    }
    const parsed: ParsedPage = await response.json();
    signal.throwIfAborted();
    return parsed;
  } catch {
    signal.throwIfAborted();
  }
}

export async function fetchBookPage(url: string, plan: PagePlan, options: FetchOptions & { signal: AbortSignal }):
  Promise<(FetchResult & { nativeHandled?: true; native?: ParsedPage }) | undefined> {
  if (!usesNativeCms() || process.env.LIBRETV_BOOK_FETCH === '0' || plan.init ||
    !plan.rows && !Object.keys(plan.fields).length) return;
  const rules = pageRules(plan);
  if (rules.some(rule => scriptRule.test(rule) || /##|@regex:/.test(rule))) return;
  const htmlMode = rules.some(hasXPath) ? process.env.LIBRETV_BOOK_XPATH !== '0' && 'xpath'
    : process.env.LIBRETV_BOOK_CSS !== '0' && rules.every(isCss) && 'css';
  const json = process.env.LIBRETV_BOOK_JSON !== '0';
  if (!htmlMode && !json) return;
  const result = await fetchBookResponse(url, options, target => JSON.stringify({ url: target, ...plan, htmlMode: htmlMode || undefined, json }));
  if (!result) return;
  return { ...result, nativeHandled: result.nativeMode ? true : undefined,
    native: result.nativeMode === 'parsed' ? await result.res.json() as ParsedPage : undefined };
}

export async function fetchBookImage(url: string, options: FetchOptions & { signal: AbortSignal }) {
  if (!usesNativeCms() || process.env.LIBRETV_BOOK_FETCH === '0') return;
  return fetchBookResponse(url, options, target => JSON.stringify(target), true);
}

async function fetchBookResponse(url: string, options: FetchOptions & { signal: AbortSignal }, payload: (target: string) => string, image = false) {
  if ([...new Headers(options.headers).keys()].some(name => !standardHeaders.test(name))) return;
  // Resolve the helper before dispatch. Once a hop starts, its response supplies
  // the fallback body, and transport errors never cause it to be sent again.
  const socket = await nativeVodSocket(options.signal).catch(() => undefined);
  options.signal.throwIfAborted();
  if (!socket) return;
  let lastNativeResponse: Response | undefined;
  let sessionRequired = false;
  const result = await fetchUpstreamWithMeta(url, {
    ...options,
    async fetchHop(target, init) {
      const headers = new Headers(init.headers);
      if (sessionRequired || [...headers.keys()].some(name => !standardHeaders.test(name))) return fetch(target, init);
      const body = payload(target);
      if (Buffer.byteLength(body) > (image ? 24 * 1024 : maxNativePlanBytes)) return fetch(target, init);
      const response = await fetchNativeBookPage(socket, body, headers, init.signal!, image);
      if (!response.headers.has('x-yytv-book-page')) throw new Error((await response.text()).slice(0, 200) || '书源请求失败');
      lastNativeResponse = response;
      sessionRequired = response.headers.has('set-cookie');
      return response;
    },
  });
  return { ...result, nativeMode: result.res === lastNativeResponse ? result.res.headers.get('x-yytv-book-page') : null };
}
