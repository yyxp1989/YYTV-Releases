/** Public provider filters shared by API validation and the recommendation UI. */
export const HOT_LISTS = [
  { id: 'douban_movie_weekly', label: '电影周榜', type: 'movie' },
  { id: 'douban_tv_chinese', label: '国产剧周榜', type: 'tv' },
  { id: 'douban_tv_global', label: '海外剧周榜', type: 'tv' },
  { id: 'douban_show_chinese', label: '国内综艺', type: 'show' },
  { id: 'douban_show_global', label: '海外综艺', type: 'show' },
  { id: 'baidu_teleplay', label: '百度热播剧', type: 'tv' },
] as const;

// Labels verified against Douban's public search_tags endpoint.
export const DOUBAN_MOVIE_TAGS = ['热门', '最新', '经典', '可播放', '豆瓣高分', '冷门佳片', '华语', '欧美', '韩国', '日本', '动作', '喜剧', '爱情', '科幻', '悬疑', '恐怖', '成长'];
export const DOUBAN_TV_TAGS = ['热门', '美剧', '英剧', '韩剧', '日剧', '国产剧', '港剧', '日本动画', '综艺', '纪录片'];
// From Douban's own movie/recommend and filter_tags responses (2026-10-23).
export const DOUBAN_GENRES = ['喜剧', '爱情', '动作', '科幻', '动画', '悬疑', '犯罪', '惊悚', '冒险', '音乐', '历史', '奇幻', '恐怖', '战争', '传记', '歌舞', '武侠', '灾难', '西部', '纪录片', '短片'];
export const DOUBAN_REGIONS = ['华语', '欧美', '韩国', '日本', '中国大陆', '美国', '中国香港', '中国台湾', '英国', '法国', '德国', '意大利', '西班牙', '印度', '泰国', '俄罗斯', '加拿大', '澳大利亚', '爱尔兰', '瑞典', '巴西', '丹麦'];
export const DOUBAN_SORTS = [
  { value: 'U', label: '近期热度' }, { value: 'T', label: '综合排序' },
  { value: 'R', label: '首映时间' }, { value: 'S', label: '高分优先' },
];
export const BANGUMI_FORMATS = ['TV', 'WEB', 'OVA', '剧场版', '动态漫画', '其他'];
export const BANGUMI_GENRES = ['科幻', '喜剧', '同人', '百合', '校园', '惊悚', '后宫', '机战', '悬疑', '恋爱', '奇幻', '推理', '运动', '耽美', '音乐', '战斗', '冒险', '萌系', '穿越', '玄幻', '乙女', '恐怖', '历史', '日常', '剧情', '武侠', '短片集', '美食', '职场'];
export const BANGUMI_REGIONS = ['日本', '欧美', '中国', '美国', '韩国', '法国', '英国', '中国香港', '俄罗斯', '苏联', '捷克', '中国台湾', '马来西亚'];
export const BANGUMI_ORIGINS = ['原创', '漫画改', '游戏改', '小说改', '动画改', '影视改'];
export const BANGUMI_SORTS = [
  { value: 'heat', label: '热度优先' }, { value: 'rank', label: '排名优先' }, { value: 'score', label: '评分优先' },
];

export const FIRST_INDIVIDUAL_YEAR = 1990;
export const BEFORE_1990 = 'before1990';

export function catalogYearOptions(currentYear = new Date().getFullYear()) {
  return [
    { value: '', label: '全部年份' },
    ...Array.from({ length: currentYear + 2 - FIRST_INDIVIDUAL_YEAR }, (_, i) => ({ value: String(currentYear + 1 - i), label: String(currentYear + 1 - i) })),
    { value: BEFORE_1990, label: '1990年之前' },
  ];
}

export function yearMatches(actual: string | undefined, expected: string): boolean {
  if (!expected) return true;
  if (expected !== BEFORE_1990) return actual === expected;
  return !!actual && /^\d{4}$/.test(actual) && +actual >= 1895 && +actual < FIRST_INDIVIDUAL_YEAR;
}

export function readYear(sp: URLSearchParams): string {
  const year = sp.get('year') || '';
  if (year === BEFORE_1990) return year;
  if (year && (!/^\d{4}$/.test(year) || +year < 1895 || +year > new Date().getFullYear() + 1)) {
    throw new Error('年份超出支持范围');
  }
  return year;
}

/** Inclusive lower / exclusive upper bounds, including the Q4 → next-year boundary. */
export function bangumiDateRange(year: string, quarter: string): string[] | undefined {
  if (!year) return undefined;
  if (year === BEFORE_1990) return ['>=1895-01-01', '<1990-01-01'];
  const month = quarter ? (+quarter - 1) * 3 + 1 : 1;
  const endMonth = quarter && +quarter < 4 ? month + 3 : 1;
  const endYear = quarter && +quarter < 4 ? +year : +year + 1;
  return [`>=${year}-${String(month).padStart(2, '0')}-01`, `<${endYear}-${String(endMonth).padStart(2, '0')}-01`];
}

export function pageOffset(sp: URLSearchParams, max = 10000): number {
  const raw = sp.get('pageStart') || '0';
  if (!/^\d+$/.test(raw) || +raw > max) throw new Error('分页位置无效');
  return +raw;
}
