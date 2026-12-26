import type { BookCatalogProvider, BookCatalogRef } from './types';
export function validBookCatalog(value: unknown): value is BookCatalogRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>, hosts = { qidian: 'www.qidian.com', fanqie: 'fanqienovel.com', zongheng: 'www.zongheng.com', jinjiang: 'www.jjwxc.net', douban: 'book.douban.com', manhuagui: 'm.manhuagui.com', qqcomic: 'ac.qq.com', mangadex: 'mangadex.org', dc: 'www.dc.com' };
  if (typeof v.provider !== 'string' || !Object.hasOwn(hosts, v.provider) || typeof v.itemId !== 'string' || !(v.provider === 'mangadex' ? /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v.itemId) : v.provider === 'dc' ? /^[a-z0-9-]{1,160}\/[a-z0-9-]{1,180}$/.test(v.itemId) : /^\d{1,24}$/.test(v.itemId)) || typeof v.url !== 'string' || v.url.length > 1000) return false;
  const provider = v.provider as BookCatalogProvider;
  try {
    const u = new URL(v.url);
    if (u.protocol !== 'https:' || u.hostname !== hosts[provider] || u.port || u.username || u.password || u.hash || v.kind !== (provider === 'douban' ? 'publication' : ['manhuagui', 'qqcomic', 'mangadex', 'dc'].includes(provider) ? 'comic' : 'web')) return false;
    if (provider === 'jinjiang' ? u.pathname !== '/onebook.php' || u.searchParams.get('novelid') !== v.itemId : !new RegExp(`^/${provider === 'dc' ? 'comics' : provider === 'mangadex' ? 'title' : provider === 'qqcomic' ? 'Comic/ComicInfo/id' : provider === 'manhuagui' ? 'comic' : provider === 'fanqie' ? 'page' : provider === 'douban' ? 'subject' : provider === 'zongheng' ? 'detail' : 'book'}/${v.itemId}/?$`).test(u.pathname)) return false;
    if (provider === 'zongheng' && u.search) return false;
  } catch { return false; }
  return ['isbn', 'translator', 'publisher', 'publishedAt', 'metric'].every(k => v[k] === undefined || typeof v[k] === 'string' && (v[k] as string).length <= 1000) && (v.rating === undefined || typeof v.rating === 'number' && v.rating > 0 && v.rating <= 10) && (v.rank === undefined || Number.isInteger(v.rank) && Number(v.rank) > 0 && Number(v.rank) <= 10000);
}
