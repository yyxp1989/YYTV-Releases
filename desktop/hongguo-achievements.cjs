const fs = require('node:fs/promises');
const { id } = require('./hongguo-library.cjs');
const { isSeasonFinale } = require('./hongguo-playback.cjs');
const { atomicJSON } = require('./updater.cjs');

const BATCH_SIZE = 12;
const CACHE_SIZE = 512;
const CACHE_VERSION = 2;
const ONE_DAY = 86400000;
const RETRY_AFTER = 300000;

function achievementDetails(seriesId, detail, plan) {
  const official = detail?.success && detail.series_id === seriesId;
  const tags = official && Array.isArray(detail.tags) ? detail.tags.flatMap(value =>
    typeof value === 'string' && value.trim() ? [value.trim().slice(0, 40)] : []).slice(0, 20) : [];
  const synopsis = official && typeof detail.description === 'string' ? detail.description.slice(0, 1500) : '';
  const has = (...values) => values.some(value => tags.includes(value));
  // Short-drama detail tags can be broad. Require an explicit cue in the synopsis for a more specific challenge.
  if (has('末世灾难', '末世', '末日') && /求生|生存|幸存/u.test(synopsis)) tags.push('末世求生');
  const ruleEscape = /规则怪谈|规则逃生|规则求生|规则[^。！？；]{0,12}(?:存活|逃生|求生|抹杀)/u.test(synopsis) ||
    (/(?:遵守|违反|触犯|破解|解构)[^。！？；]{0,8}规则/u.test(synopsis) &&
      /被迫|被困|求生|存活|逃生|死亡|抹杀/u.test(synopsis));
  if (has('副本闯关', '无限流', '生存游戏') && ruleEscape) tags.push('规则逃生');
  if (has('高能生存', '副本闯关', '无限流') && /(?:神秘|致命|生存|死亡)考试|考试难度|考试网络/u.test(synopsis)) tags.push('考试闯关');
  const row = plan?.rows.find(season => season.id === seriesId);
  const linked = plan?.key && plan.rows.length > 1 && row &&
    plan.rows.filter(season => season.season === row.season).length === 1;
  const shortSeason = linked ? {
    key: plan.key,
    index: row.season,
    finale: !plan.partial && isSeasonFinale(row.title) && plan.rows.every(season => season.season <= row.season),
  } : undefined;
  const format = official && typeof detail.yytv_format === 'string' ? [detail.yytv_format.slice(0, 40)] : [];
  return { seriesId, tags: [...new Set([...format, ...tags])], ...(shortSeason && { shortSeason }) };
}

class ShortAchievementDetails {
  constructor(file, load, stopped) {
    Object.assign(this, { file, load, stopped });
    this.queue = Promise.resolve();
  }

  read(seriesIds) {
    if (!Array.isArray(seriesIds) || seriesIds.length > BATCH_SIZE || seriesIds.some(value =>
      typeof value !== 'string' || id(value) !== value)) throw new Error('短剧编号无效');
    const requested = [...new Set(seriesIds)];
    const result = this.queue.then(() => this.refresh(requested));
    this.queue = result.catch(() => {});
    return result;
  }

  async refresh(requested) {
    if (this.stopped() || !requested.length) return [];
    this.entries ??= await this.loadCache();
    const now = Date.now();
    const pending = requested.filter(seriesId => {
      const entry = this.entries.get(seriesId);
      return entry?.version !== CACHE_VERSION || entry.expires <= now;
    });
    for (let offset = 0; offset < pending.length && !this.stopped(); offset += 2) {
      await Promise.all(pending.slice(offset, offset + 2).map(async seriesId => {
        const { detail, plan } = await this.load(seriesId).catch(() => ({}));
        if (this.stopped()) return;
        const cached = this.entries.get(seriesId);
        const previous = cached?.value;
        const value = achievementDetails(seriesId, detail, plan);
        if (!detail?.success && previous) value.tags = previous.tags;
        if (plan?.partial !== false && !value.shortSeason && cached?.version === CACHE_VERSION && previous?.shortSeason) {
          value.shortSeason = previous.shortSeason;
        }
        this.entries.set(seriesId, { value, version: CACHE_VERSION, expires: Date.now() + (detail?.success && plan?.partial === false ? ONE_DAY : RETRY_AFTER) });
      }));
    }
    if (pending.length && !this.stopped()) {
      this.entries = new Map([...this.entries].sort((a, b) => b[1].expires - a[1].expires).slice(0, CACHE_SIZE));
      await atomicJSON(this.file, [...this.entries]).catch(() => {});
    }
    return requested.flatMap(seriesId => {
      const value = this.entries.get(seriesId)?.value;
      return value ? [value] : [];
    });
  }

  async loadCache() {
    try {
      if ((await fs.stat(this.file)).size <= 1024 * 1024) {
        const rows = JSON.parse(await fs.readFile(this.file, 'utf8'));
        return new Map(rows.filter(([key, entry]) => id(key) === key && entry?.value?.seriesId === key));
      }
    } catch { /* The metadata cache can be rebuilt from the detail provider. */ }
    return new Map();
  }
}

module.exports = { ShortAchievementDetails, achievementDetails };
