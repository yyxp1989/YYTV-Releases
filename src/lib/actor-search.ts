import crypto from 'node:crypto';
import { actorCredits, actorJson, resolveActor } from './actor-directory';
import { creditedWork, mergeActorWork, sameActorWork, sourceActorWork, type ActorPerson, type ActorSearchPage, type ActorWork } from './actor-search-model';
import { cmsRequestHeaders, parseSearchList } from './cms-parser';
import { cmsPageOk, readCmsPage, usesNativeCms } from './cms-service';
import { sourceSupportsKind, sourcesForKind } from './source-policy';
import type { SourceConfig } from './types';

const TTL = 20 * 60 * 1000, MAX_WORKS = 400, MAX_ROUNDS = 150;
type SourceCursor = { source: SourceConfig; page: number; failures: number; seen: Set<string> };
type Session = { id: string; owner: string; query: string; person: ActorPerson; sources: SourceCursor[];
  works: ActorWork[]; offset: number; directoryDone: boolean; directoryFailures: number; directorySeen: Set<string>;
  warnings: Set<string>; limited: boolean; revision: number; expires: number;
  last?: { revision: number; page: ActorSearchPage }; flight?: Promise<ActorSearchPage> };
const sessions = new Map<string, Session>();
export class ActorSearchExpired extends Error {}
const empty = (): ActorSearchPage => ({ person: null, items: [], warnings: [] });
export function actorSourceConfigs(value: unknown): SourceConfig[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('点播源参数无效');
  return value.map(raw => {
    if (!raw || typeof raw !== 'object') throw new Error('点播源参数无效');
    const source = raw as SourceConfig;
    if (typeof source.key !== 'string' || !source.key || source.key.length > 100 || typeof source.name !== 'string' || source.name.length > 200 || typeof source.url !== 'string' || source.url.length > 2048) throw new Error('点播源参数无效');
    return { key: source.key, name: source.name, url: source.url, preferred: source.preferred === true, isAdult: source.isAdult === true,
      scope: source.scope === 'anime' ? 'anime' as const : undefined,
      adultCatalog: source.adultCatalog, adultOnly: source.adultOnly === true, hasGeneralCatalog: source.hasGeneralCatalog === false ? false : undefined,
      disabledVodKinds: Array.isArray(source.disabledVodKinds)
        ? source.disabledVodKinds.filter(kind => kind === 'movie' || kind === 'tv' || kind === 'anime') : undefined,
      disabledVodClassIds: Array.isArray(source.disabledVodClassIds)
        ? source.disabledVodClassIds.filter(id => typeof id === 'string' && id.length <= 32).slice(0, 80) : undefined,
      vodKinds: Array.isArray(source.vodKinds) ? source.vodKinds.filter(kind => kind === 'movie' || kind === 'tv' || kind === 'anime') : undefined };
  });
}
export async function beginActorSearch(query: string, configs: SourceConfig[], owner: string, signal: AbortSignal): Promise<ActorSearchPage> {
  const person = await resolveActor(query, signal);
  if (!person.value) return empty();
  const seen = new Set<string>();
  const sources = sourcesForKind(configs).filter(source => {
    if (source.isAdult || seen.has(source.url) || !(sourceSupportsKind(source, 'movie') || sourceSupportsKind(source, 'tv'))) return false;
    seen.add(source.url); return true;
  }).sort((a, b) => Number(b.preferred) - Number(a.preferred));
  for (const [id, session] of sessions) if (session.expires < Date.now() && !session.flight) sessions.delete(id);
  if (sessions.size >= 12) {
    const idle = [...sessions.values()].find(session => !session.flight);
    if (idle) sessions.delete(idle.id); else throw new Error('搜索繁忙，请稍后重试');
  }
  const session: Session = { id: crypto.randomBytes(16).toString('hex'), owner, query, person: person.value,
    sources: sources.slice(0, 40).map(source => ({ source, page: 1, failures: 0, seen: new Set() })), works: [], offset: 0,
    directoryDone: false, directoryFailures: 0, directorySeen: new Set(), warnings: new Set(person.stale ? ['人物资料暂未刷新，正在使用已保存的索引。'] : []),
    limited: sources.length > 40, revision: 0, expires: Date.now() + TTL };
  if (sources.length > 40) session.warnings.add('本次最多检查 40 个点播源，可在设置中调整启用来源。');
  sessions.set(session.id, session);
  try { return await readSessionPage(session, signal); }
  catch (error) { sessions.delete(session.id); throw error; }
}
export async function nextActorPage(cursor: string, owner: string, signal: AbortSignal): Promise<ActorSearchPage> {
  const match = /^([a-f0-9]{32})\.(\d{1,3})$/.exec(cursor);
  const session = match && sessions.get(match[1]);
  if (!session || session.owner !== owner || session.expires < Date.now()) throw new ActorSearchExpired('搜索已过期，请重新加载');
  const revision = Number(match![2]);
  if (session.last?.revision === revision) return session.last.page;
  if (session.revision !== revision) throw new ActorSearchExpired('搜索已过期，请重新加载');
  return readSessionPage(session, signal);
}
async function sourcePage(cursor: SourceCursor, query: string, signal: AbortSignal) {
  const url = new URL(cursor.source.url);
  url.searchParams.set('ac', 'videolist'); url.searchParams.set('wd', query); url.searchParams.set('pg', String(cursor.page));
  const page = usesNativeCms() ? await readCmsPage(url.href, 'actor', 6000, signal) : undefined;
  if (page && (!cmsPageOk(page) || page.error)) throw new Error('点播索引暂不可用');
  const raw = (page ? page.body : await actorJson(url.href, signal, cmsRequestHeaders())) as { list?: unknown; pagecount?: unknown; total?: unknown; limit?: unknown };
  const items = parseSearchList(raw, cursor.source, page?.videos);
  const count = Array.isArray(raw.list) ? raw.list.length : 0;
  const declared = Number(raw.pagecount), total = Number(raw.total), limit = Number(raw.limit);
  const pages = Number.isFinite(declared) && declared >= 1 ? Math.ceil(declared)
    : total > 0 && limit > 0 ? Math.ceil(total / limit) : count >= (limit > 0 ? limit : 20) ? cursor.page + 1 : cursor.page;
  const signature = crypto.createHash('sha256').update(items.map(item => item.vodId).join('\n')).digest('hex');
  return { items, more: count > 0 && cursor.page < Math.min(50, pages), limited: cursor.page >= 50 && pages > 50, signature };
}
function readSessionPage(session: Session, external: AbortSignal): Promise<ActorSearchPage> {
  if (session.flight) return session.flight;
  const flight = loadPage(session, external).finally(() => { session.flight = undefined; });
  session.flight = flight; return flight;
}
async function loadPage(session: Session, external: AbortSignal): Promise<ActorSearchPage> {
  const signal = AbortSignal.any([external, AbortSignal.timeout(14000)]);
  // Round-robin across every enabled source: preference orders requests, never truncates a filmography.
  const batch = session.sources.slice(0, 6);
  const outcomes: Array<{ cursor: SourceCursor; data?: Awaited<ReturnType<typeof sourcePage>> }> = [];
  let next = 0;
  const sourceJobs = Promise.all(Array.from({ length: Math.min(3, batch.length) }, async () => {
    while (next < batch.length) {
      const cursor = batch[next++];
      try { outcomes.push({ cursor, data: await sourcePage(cursor, session.query, signal) }); }
      catch { outcomes.push({ cursor }); }
    }
  }));
  const directory = session.directoryDone ? undefined : await actorCredits(session.person, session.offset, signal).catch(() => undefined);
  await sourceJobs;
  external.throwIfAborted();
  const updates = new Map<string, ActorWork>();
  const add = (work: ActorWork | undefined) => {
    if (!work) return;
    const index = session.works.findIndex(old => old.doubanId && old.doubanId === work.doubanId || sameActorWork(old, work));
    if (index >= 0) {
      const merged = mergeActorWork(session.works[index], work);
      session.works[index] = merged; updates.set(merged.key, merged);
    } else if (session.works.length < MAX_WORKS) { session.works.push(work); updates.set(work.key, work); }
    else session.limited = true;
  };
  if (!session.directoryDone) {
    if (directory) {
      const { works, total } = directory.value;
      const signature = crypto.createHash('sha256').update(JSON.stringify(works.map(row => (row as { work?: { id?: unknown } })?.work?.id))).digest('hex');
      const repeated = session.directorySeen.has(signature) && works.length > 0;
      if (repeated) session.warnings.add('人物作品索引重复返回同一页，已停止重复加载。');
      else for (const row of works) add(creditedWork(row));
      session.directorySeen.add(signature); session.offset += works.length; session.directoryFailures = 0;
      session.directoryDone = repeated || !works.length || session.offset >= total || session.offset >= 1000;
      if (session.offset >= 1000 && total > 1000) session.limited = true;
      if (directory.stale) session.warnings.add('部分人物作品暂未刷新，正在使用已保存的索引。');
    } else if (++session.directoryFailures >= 2) {
      session.directoryDone = true; session.warnings.add('人物作品索引暂未查询完整，已保留可确认的结果。');
    }
  }
  // All changes commit only after the request's cancellation check, so a retry cannot skip an aborted page.
  session.sources.splice(0, batch.length);
  for (const { cursor, data } of outcomes) {
    if (!data) {
      if (++cursor.failures < 2) session.sources.push(cursor);
      else session.warnings.add(`「${cursor.source.name}」暂未查询完整，已保留其他来源的结果。`);
      continue;
    }
    const repeated = cursor.seen.has(data.signature);
    if (repeated && data.items.length) session.warnings.add(`「${cursor.source.name}」重复返回同一页，已停止重复加载。`);
    else for (const item of data.items) {
      const work = sourceActorWork(item, session.person);
      if (work && sourceSupportsKind(cursor.source, work.kind)) add(work);
    }
    cursor.seen.add(data.signature); cursor.failures = 0;
    if (data.limited) session.limited = true;
    if (!repeated && data.more) { cursor.page++; session.sources.push(cursor); }
  }
  if (session.works.length >= MAX_WORKS || session.revision >= MAX_ROUNDS) session.limited = true;
  const more = (session.sources.length > 0 || !session.directoryDone) && session.works.length < MAX_WORKS && session.revision < MAX_ROUNDS;
  const revision = session.revision++;
  session.expires = Date.now() + TTL;
  const page: ActorSearchPage = { person: session.person, items: [...updates.values()], warnings: [...session.warnings], limited: session.limited,
    ...(more ? { nextCursor: `${session.id}.${session.revision}` } : {}) };
  session.last = { revision, page };
  return page;
}
