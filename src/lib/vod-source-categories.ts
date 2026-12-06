import type { VodAdultCatalog, VodSourceCategory } from './types';
import { adultSectionOf, hSectionOfCategory, isHAncillaryCategory, type AdultMediaSection } from './adult-catalog';

// 伦理是题材。只有 AV、里番、色情等明确标识才归入 H。
export function isEthicsCategory(name: string): boolean {
  const text = name.normalize('NFKC');
  return /伦理|倫理/.test(text) && !/里番|裏番|情色|色情|三级片|三級片|无码|無碼|有码|有碼|18\s*[+禁]|(?:^|[^a-z\d])(?:J?AV|R[-\s]?18G?|NSFW)(?=$|[^a-z\d])/i.test(text);
}

export function isExplicitAdultCategory(name: string): boolean {
  if (isEthicsCategory(name)) return false;
  const text = name.normalize('NFKC').trim();
  return /里番|裏番|成人|情色|色情|三级片|三級片|无码|無碼|有码|有碼|福利(?:片|视频|影片|资源|資源)|18\s*[+禁]|(?:^|[^a-z\d])(?:J?AV|HENTAI|R[-\s]?18G?|NSFW)(?=$|[^a-z\d])/i.test(text) ||
    /^(?:(?:国产|國產|中国|中國|港台|日本|韩国|韓國|日韩|日韓|欧美|歐美|亚洲|亞洲)\s*)?(?:三级|三級)(?:类|類|区|區)?$/.test(text);
}

type CategoryKind = NonNullable<VodSourceCategory['kind']>;

const CATEGORY_RULES: readonly [CategoryKind, RegExp][] = [
  ['anime', /动漫|動畫|动画|卡通|番剧|番劇|新番|国漫|國漫|日漫|韩漫|韓漫|\banime\b|animation|cartoon/i],
  ['tv', /电视剧|電視劇|剧集|劇集|连续[剧劇]|連續劇|短[剧劇]|網劇|网剧|家庭[剧劇]|伦理剧|倫理劇|[美英日韩韓泰港台臺陆陸欧歐美国产國產]剧|[美英日韩韓泰港台臺陸歐美國產]劇|综艺|綜藝|\btv(?:\s+series)?\b|drama|series/i],
  ['movie', /电影|電影|影片|(伦理|倫理|动作|動作|喜剧|喜劇|剧情|劇情|科幻|悬疑|懸疑|纪录|紀錄|恐怖|爱情|愛情|战争|戰爭|犯罪|灾难|災難|惊悚|驚悚)[片類]|movie|films?\b/i],
];

export function categoryKinds(name: string): CategoryKind[] {
  const kinds = new Set<CategoryKind>();
  for (const part of name.split(/[、，,|｜/／;；]+/)) {
    if (isExplicitAdultCategory(part)) kinds.add('adult');
    else for (const [kind, pattern] of CATEGORY_RULES) if (pattern.test(part)) kinds.add(kind);
  }
  return [...kinds];
}

export function reclassifyEthicsCategories(categories: VodSourceCategory[]): VodSourceCategory[] {
  return categories.flatMap(category => {
    if (category.kind !== 'adult' || !isEthicsCategory(category.name)) return [category];
    const kinds = categoryKinds(category.name);
    return kinds.length ? kinds.map(kind => ({ ...category, kind })) : [{ ...category, kind: undefined }];
  });
}

function categoryId(value: unknown): string {
  return (typeof value === 'string' || typeof value === 'number' ? String(value) : '').trim().slice(0, 32);
}

function catalogLabel(name: string) {
  return name.normalize('NFKC').trim().slice(0, 48);
}

/** Sources sometimes name child categories by region only. Follow their declared parent in that case. */
export function parseVodSourceCategories(input: unknown): VodSourceCategory[] {
  return readVodSourceCategories(input).categories;
}

export function readVodSourceCategories(input: unknown): { categories: VodSourceCategory[]; complete: boolean } {
  if (!Array.isArray(input)) return { categories: [], complete: false };
  type Category = { name: string; id: string; parent: string };
  const items: Category[] = [];
  let complete = true;
  const append = (rows: unknown[], inheritedParent = '', depth = 0) => {
    if (depth >= 8) { complete &&= rows.length === 0; return; }
    for (const value of rows) {
      if (items.length >= 80) { complete = false; return; }
      if (!value || typeof value !== 'object') { complete = false; continue; }
      const { type_id, type_pid, type_name, children } = value as Record<string, unknown>;
      if (typeof type_name !== 'string' || !type_name.trim()) { complete = false; continue; }
      const id = categoryId(type_id), explicitParent = categoryId(type_pid);
      items.push({ name: type_name.trim().slice(0, 48), id, parent: explicitParent && explicitParent !== '0' ? explicitParent : inheritedParent });
      if (Array.isArray(children)) append(children, id, depth + 1);
    }
  };
  append(input);
  const byId = new Map(items.filter(item => item.id).map(item => [item.id, item]));
  const seen = new Set<string>();
  const categories = items.flatMap(item => {
    let kinds = categoryKinds(item.name), parent = item.parent;
    let hSection: AdultMediaSection | undefined;
    for (let depth = 0; parent && depth < 8; depth++) {
      const group = byId.get(parent);
      if (!group) break;
      const inherited = categoryKinds(group.name);
      if (inherited.length === 1 && inherited[0] === 'adult') {
        kinds = inherited;
        if (!isEthicsCategory(item.name) && !isHAncillaryCategory(item.name) && adultSectionOf({ typeName: item.name }) !== 'short') {
          hSection = hSectionOfCategory(group.name);
        }
        break;
      }
      if (!kinds.length) kinds = inherited;
      parent = group.parent;
    }
    return (kinds.length ? kinds : [undefined]).flatMap(kind => {
      const key = JSON.stringify([kind, item.id, item.name]);
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ name: item.name, kind, ...(item.id && { typeId: item.id }), ...(hSection && { hSection }) }];
    });
  });
  return { categories, complete };
}

export function adultVodCatalog(categories: VodSourceCategory[] = []): VodAdultCatalog {
  const ordinaryNames = new Set(categories.filter(category => category.kind !== 'adult').map(category => catalogLabel(category.name)));
  const adult = categories.filter(category => category.kind === 'adult');
  return {
    ids: [...new Set(adult.flatMap(category => category.typeId ? [category.typeId] : []))].sort(),
    names: [...new Set(adult.map(category => catalogLabel(category.name)).filter(name => !ordinaryNames.has(name)))].sort(),
  };
}

export function mergeAdultVodCatalog(categories: VodSourceCategory[], saved?: VodAdultCatalog): VodAdultCatalog | undefined {
  if (!categories.length) return saved;
  const current = adultVodCatalog(categories);
  const ambiguousNames = new Set(categories.filter(category => category.kind !== 'adult').map(category => catalogLabel(category.name)));
  return {
    ids: [...new Set([...current.ids, ...(Array.isArray(saved?.ids) ? saved.ids : [])])],
    names: [...new Set([...current.names, ...(Array.isArray(saved?.names) ? saved.names : [])])].filter(name => !ambiguousNames.has(name)),
  };
}

export function matchesAdultVodCatalog(row: { type_id?: unknown; type_name?: unknown }, evidence?: VodAdultCatalog): boolean {
  if (!evidence || (typeof row.type_name === 'string' && isEthicsCategory(row.type_name))) return false;
  return (Array.isArray(evidence.ids) && evidence.ids.includes(categoryId(row.type_id))) ||
    (typeof row.type_name === 'string' && Array.isArray(evidence.names) && evidence.names.includes(catalogLabel(row.type_name)));
}
