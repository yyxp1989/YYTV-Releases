/** Declarative rules only: never execute code received from the update server. */
export interface AdRule {
  id: string;
  action: 'keep' | 'remove';
  sources?: string[];
  hosts?: string[];
  pathSegments?: string[];
  query?: { key: string; value?: string }[];
}
export interface AdRuleSet {
  schemaVersion: 1;
  version: number;
  updatedAt: string;
  rules: AdRule[];
}
export const AD_RULE_PURPOSE = 'yytv-hls-ad-rules-v1';
export const AD_RULE_MAX_BYTES = 128 * 1024;

export function validateAdRules(value: unknown): AdRuleSet {
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const strings = (v: unknown, pattern: RegExp) => Array.isArray(v) && v.length > 0 && v.length <= 64 && v.every(x => typeof x === 'string' && x.length <= 200 && pattern.test(x));
  if (!object(value) || Object.keys(value).some(k => !['schemaVersion', 'version', 'updatedAt', 'rules'].includes(k)) || value.schemaVersion !== 1 || !Number.isSafeInteger(value.version) || Number(value.version) < 1 || typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt)) || !Array.isArray(value.rules) || value.rules.length > 200) throw new Error('无效的广告规则');
  const ids = new Set();
  for (const r of value.rules) {
    if (!object(r) || Object.keys(r).some(k => !['id', 'action', 'sources', 'hosts', 'pathSegments', 'query'].includes(k)) || typeof r.id !== 'string' || !/^[a-z0-9-]{1,80}$/.test(r.id) || ids.has(r.id) || !['keep', 'remove'].includes(String(r.action))) throw new Error('无效的规则条目');
    ids.add(r.id);
    if (r.sources !== undefined && !strings(r.sources, /^[\w.-]+$/)) throw new Error('无效的来源范围');
    if (r.hosts !== undefined && !strings(r.hosts, /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$/)) throw new Error('无效的域名范围');
    if (r.pathSegments !== undefined && !strings(r.pathSegments, /^[\w.-]+$/)) throw new Error('无效的路径特征');
    if (r.query !== undefined && (!Array.isArray(r.query) || !r.query.length || r.query.length > 32 || !r.query.every(q => object(q) && Object.keys(q).every(k => ['key', 'value'].includes(k)) && typeof q.key === 'string' && /^[\w.-]{1,80}$/.test(q.key) && (q.value === undefined || typeof q.value === 'string' && q.value.length <= 200)))) throw new Error('无效的查询特征');
    // A rule must carry a concrete URI signature, not just a source/host name.
    if (!r.pathSegments && !r.query) throw new Error('规则缺少片段特征');
  }
  return value as unknown as AdRuleSet;
}

/** Resolve both modern and legacy same-origin proxy forms, without following arbitrary URL parameters. */
export function originalMediaUrl(value: string, base = 'https://libretv.localhost/'): URL | undefined {
  try {
    let url = new URL(value, base);
    for (let depth = 0; depth < 5; depth++) {
      if (!/^\/api\/(?:proxy|live\/stream)(?:\/|$)/.test(url.pathname)) break;
      const target = url.searchParams.get('url') || decodeURIComponent(url.pathname.replace(/^\/api\/(?:proxy|live\/stream)\//, ''));
      if (!/^https?:\/\//i.test(target)) return undefined;
      url = new URL(target);
    }
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : undefined;
  } catch { return undefined; }
}

export function matchAdRule(uri: string, base: string, source: string, rules: AdRuleSet): 'keep' | 'remove' | undefined {
  const url = originalMediaUrl(uri, base);
  if (!url) return;
  let segments: string[];
  try { segments = decodeURIComponent(url.pathname).toLowerCase().split('/'); } catch { return; }
  const matches = rules.rules.filter(rule =>
    (!rule.sources || rule.sources.includes(source)) &&
    (!rule.hosts || rule.hosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) &&
    (!!rule.pathSegments?.some(p => segments.includes(p.toLowerCase())) || !!rule.query?.some(q => url.searchParams.has(q.key) && (q.value === undefined || url.searchParams.get(q.key) === q.value)))
  );
  return matches.some(r => r.action === 'keep') ? 'keep' : matches.some(r => r.action === 'remove') ? 'remove' : undefined;
}
