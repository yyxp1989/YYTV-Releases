import { afterEach, expect, it, vi } from 'vitest';
import { BookEngine } from './engine';
import { parseBookSources } from './sources';
import { ruleElements, ruleString, runBookScript, type RuleContext } from './rules';
import { parseBookRequestOptions } from './request-rules';
import { BookRuleError } from './rule-errors';
import { bookProbeError } from './probe';
import { fetchUpstreamWithMeta } from '@/lib/fetch-utils';
vi.mock('@/lib/fetch-utils', () => ({ fetchUpstreamWithMeta: vi.fn() }));
const source = parseBookSources(JSON.stringify({ bookSourceName: '兼容样例', bookSourceUrl: 'https://example.com/', searchUrl: '/search', ruleSearch: { bookList: '.book' } })).sources[0];
const context = (): RuleContext => ({ source, baseUrl: source.bookSourceUrl, key: '中文', page: 1, signal: AbortSignal.timeout(5000), variables: {}, request: async () => '' });
afterEach(() => vi.clearAllMocks());
it('runs CSS followed by JS on bounded DOM elements and returns ordinary readable HTML', async () => {
  const ctx = context(), html = '<article><a href="/one">山海</a></article><article><a href="/two">远行</a></article>';
  const rows = await ruleElements(html, 'article\n<js>result.toArray().filter(x=>x.text().includes("山海"))</js>', ctx);
  expect(rows).toHaveLength(1); expect(typeof rows[0]).toBe('string'); expect(await ruleString(rows[0], 'a@href', ctx)).toBe('/one');
  expect(await runBookScript('java.getElements("article").get(0).select("a").get(0).attr("href")', html, ctx)).toBe('/one');
  expect(await runBookScript('java.getElement("article").size()', html, ctx)).toBe(2);
});
it('supports setContent, @@ selectors, text replacement and string lists without exposing a host DOM', async () => {
  const ctx = context();
  expect(await runBookScript('java.setContent("<p>作者：林川</p>");java.getString("@@p@text##作者：##")', '', ctx)).toBe('林川');
  expect(await runBookScript('java.getStringList("p@text").toArray()', '<p>甲</p><p>乙</p>', ctx)).toEqual(['甲', '乙']);
  expect(await ruleString('<p>旧书</p>', 'p@text\n<js>result+"·新篇"</js>##旧##新', ctx)).toBe('新书·新篇');
});
it('uses a source-scoped, size and expiry bounded in-memory cache', async () => {
  const first = new BookEngine({ ...source, ruleSearch: { bookList: '.cached' } }, AbortSignal.timeout(5000));
  await runBookScript('cache.put("sign",true,86400)', '', first.ctx);
  const next = new BookEngine(first.source, AbortSignal.timeout(5000)), other = new BookEngine({ ...first.source, searchUrl: '/other' }, AbortSignal.timeout(5000));
  expect(await runBookScript('cache.get("sign")', '', next.ctx)).toBe(true); expect(await runBookScript('cache.get("sign")', '', other.ctx)).toBeNull();
  first.ctx.cache!.get('sign')!.expiresAt = Date.now() - 1; expect(await runBookScript('cache.get("sign")', '', next.ctx)).toBeNull();
  await expect(runBookScript('cache.put("huge","x".repeat(5000),10)', '', next.ctx)).rejects.toMatchObject({ code: 'limit' });
});
it('allows JSONPath property-presence filtering and keeps arbitrary expressions disabled', async () => {
  const ctx = context(), data = { items: [{ novelName: '甲' }, { author: '乙' }, { novelName: '' }] };
  expect(await ruleElements(data, '$.items[?(@.novelName)]', ctx)).toEqual([{ novelName: '甲' }]);
  expect(await ruleString(data, '$.items[?(@.novelName)].novelName', ctx)).toBe('甲');
  await expect(ruleElements(data, '$.items[?(@.constructor.constructor("return process")())]', ctx)).rejects.toMatchObject({ code: 'unsupported' });
  expect(await runBookScript('typeof process+":"+typeof require+":"+typeof Packages', '', ctx)).toBe('undefined:undefined:undefined');
});
it('does not split fallback operators inside a regex and supports Legado first-match extraction', async () => {
  const ctx = context(), html = '<article>小说名称<br>作者：林川|分类：文学</article>';
  expect(await ruleString(html, '##作者：(.*?)[\\||<]##$1###', ctx)).toBe('林川');
  expect(await ruleString('<p>甲||乙</p>', 'i@text||p@text##\\|\\|##与', ctx)).toBe('甲与乙');
});
it('supports URL post-processing and GBK form encoding, while normal JSON remains Unicode', async () => {
  vi.mocked(fetchUpstreamWithMeta).mockImplementation(async url => ({ res: new Response('ok'), finalUrl: url }));
  const engine = new BookEngine(source, AbortSignal.timeout(5000), '中文');
  await engine.request('/search?,{charset:"gbk",method:"POST",body:"keyword={{key}}"}\n@js:java.put("key",key);result');
  expect(engine.ctx.variables.key).toBe('中文'); expect(vi.mocked(fetchUpstreamWithMeta).mock.calls[0][1]).toMatchObject({ method: 'POST', body: 'keyword=%D6%D0%CE%C4', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=gbk' } });
  await engine.request('<js>java.put("ready","yes");</js>/book/{{page}}'); expect(vi.mocked(fetchUpstreamWithMeta).mock.calls.at(-1)?.[0]).toBe('https://example.com/book/1');
});
it('parses embedded template quotes before expanding JSON headers and bodies', async () => {
  vi.mocked(fetchUpstreamWithMeta).mockImplementation(async url => ({ res: new Response('ok'), finalUrl: url }));
  const engine = new BookEngine(source, AbortSignal.timeout(5000), '中文');
  const raw = `/search,{method:'POST',body:'{{JSON.stringify({"keyword":key})}}',headers:{"X-Query":"{{String(\"a\\\"b\")}}"}}`;
  await engine.request(raw);
  expect(vi.mocked(fetchUpstreamWithMeta).mock.calls[0][1]).toMatchObject({ body: '{"keyword":"中文"}', headers: { 'X-Query': 'a"b' } });
  expect(() => parseBookRequestOptions('{not valid')).toThrow(BookRuleError);
});
it('names a missing helper and separates unsupported, syntax, execution and upstream failures', async () => {
  await expect(runBookScript('java.post("/not-supported", "", {})', '', context())).rejects.toMatchObject({ code: 'unsupported', message: '尚未支持书源接口：java.post' });
  await expect(runBookScript('var broken =', '', context())).rejects.toMatchObject({ code: 'syntax' });
  const ctx = context(); ctx.request = async () => { throw new Error('书源返回 HTTP 502'); };
  await expect(runBookScript('java.ajax("/down")', '', ctx)).rejects.toThrow('HTTP 502');
  expect(bookProbeError(new BookRuleError('syntax', '规则语法错误')).code).toBe('syntax'); expect(bookProbeError(new Error('HTTP 502')).code).toBe('http');
  await expect(runBookScript('try{cookie.getCookie(baseUrl)}catch(e){java.longToast("失败")}', '', ctx)).rejects.toMatchObject({ code: 'unsupported', message: '尚未支持书源接口：cookie.getCookie' });
});
it('keeps browser execution unsupported without issuing the request', async () => {
  const engine = new BookEngine(source, AbortSignal.timeout(5000));
  await expect(engine.request('/dynamic,{webView:true}')).rejects.toMatchObject({ code: 'unsupported' }); expect(fetchUpstreamWithMeta).not.toHaveBeenCalled();
});
