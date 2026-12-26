import { BANGUMI_REGIONS, DOUBAN_REGIONS } from './recommend-filters';

export const REGION_GROUPS = ['中国', '欧美', '日本', '韩国', '其他'] as const;
export type RegionGroup = (typeof REGION_GROUPS)[number];

const CHINA = new Set(['中国', '中国大陆', '大陆', '内地', '中国香港', '香港', '中国台湾', '台湾', '中国澳门', '澳门', '华语']);
const WESTERN = new Set([
  '欧美', '美国', '加拿大', '英国', '法国', '德国', '意大利', '西班牙', '俄罗斯', '苏联', '爱尔兰', '瑞典', '丹麦',
  '捷克', '波兰', '葡萄牙', '荷兰', '比利时', '瑞士', '奥地利', '挪威', '芬兰', '冰岛', '匈牙利', '希腊',
  '罗马尼亚', '保加利亚', '克罗地亚', '塞尔维亚', '斯洛文尼亚', '斯洛伐克', '乌克兰', '白俄罗斯', '立陶宛',
  '拉脱维亚', '爱沙尼亚', '卢森堡', '马耳他', '阿尔巴尼亚', '摩尔多瓦', '南斯拉夫', '捷克斯洛伐克',
  '巴西', '墨西哥', '阿根廷', '智利', '乌拉圭', '巴拉圭', '秘鲁', '哥伦比亚', '委内瑞拉', '厄瓜多尔',
  '玻利维亚', '哥斯达黎加', '古巴', '巴拿马', '危地马拉', '牙买加',
]);
const UNKNOWN = new Set(['', '未知', '不详', '暂无', '未定', 'N/A', 'null', 'undefined', '-']);

/** Preserve original country metadata; grouping is only used for the local filter. */
export function regionGroup(region: string): RegionGroup | undefined {
  const value = region.trim();
  if (UNKNOWN.has(value)) return undefined;
  if (CHINA.has(value)) return '中国';
  if (WESTERN.has(value)) return '欧美';
  if (value === '日韩') return undefined;
  return value === '日本' || value === '韩国' ? value : '其他';
}

export const REGION_METADATA_LABELS = [...new Set([
  ...DOUBAN_REGIONS, ...BANGUMI_REGIONS, ...CHINA, ...WESTERN,
  '韩国', '朝鲜', '印度', '泰国', '马来西亚', '澳大利亚', '新西兰', '新加坡', '印度尼西亚', '菲律宾', '越南',
  '土耳其', '伊朗', '以色列', '南非', '埃及',
])];

/** Migrate old per-country preferences without dropping the other saved filters. */
export function readRegionFilter(value: string): string {
  if (!value || value === '日韩') return '';
  if ((REGION_GROUPS as readonly string[]).includes(value)) return value;
  if (!REGION_METADATA_LABELS.includes(value)) throw new Error('不支持的筛选条件: region');
  return regionGroup(value) || '';
}

/** Bangumi meta tags are AND, so grouped countries must be requested separately (OR). */
export function nativeRegionQueries(provider: 'douban' | 'bangumi', selected: string): string[] {
  if (!selected) return [''];
  if (!(REGION_GROUPS as readonly string[]).includes(selected)) return [selected];
  if (selected === '日本' || selected === '韩国') return [selected];
  if (provider === 'douban') {
    if (selected === '中国') return ['华语'];
    if (selected === '欧美') return [selected];
    // Include a broad page for countries outside the provider's preset choices.
    return [...DOUBAN_REGIONS.filter((r) => regionGroup(r) === '其他'), ''];
  }
  const countries = BANGUMI_REGIONS.filter((r) => regionGroup(r) === selected);
  return selected === '其他' ? [...countries, ''] : countries;
}
