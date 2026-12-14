'use client';

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { QualityEntry, SourceConfig, LiveSourceConfig, SourceCheckRecord, SourceCheckTarget, SourceListPayload, SourceSearchOutcome } from './types';
import { migrateSkipMarks, type SkipMark, type SkipSegment } from './skip-marks';
import { isQualityEntryFresh, mergeQualityEntries, qualityKey } from './quality';
import { clearLiveProbeResultsDb, loadLiveProbeResults, saveLiveProbeResults } from './db';
import { PERSIST_KEY, createThrottledStorage } from './persist-storage';
import { isFixedAdultSource, newImportedSourceKey, sourceCheckFingerprint, sourceIdentity, sourcePreferenceKey, sourceSupportsKind, withSourcePreference } from './source-policy';
import { BUILT_IN_VOD_TAGS, DEFAULT_VOD_SOURCE_BINDINGS, manualVodTags, normalizeVodSourceBindings, vodTagOptions, withVodSourceBindings, type VodBindingTag, type VodCategoryUsageEdits, type VodSourceBindings, type VodSourceTagEdits, type VodSourceTagId, type VodSourceTags } from './vod-source-tags';
import { validateSourceUrl } from './utils';
import { DEFAULT_AUDIO_NORMALIZATION, normalizeAudioSettings, type AudioNormalizationSettings } from './audio-normalization';
import { ADULT_FILTER_PRESET_VERSION, defaultAdultContentFilters, normalizeAdultContentFilters, restoreAdultContentFilters, type AdultContentFilters } from './adult-content-filters';
import { H_METADATA_TASK_INTERVAL, normalizeAdultMetadataTaskInterval } from './adult-metadata';
import type { AdultMediaSection, AdultSection } from './adult-catalog';
import { normalizeAdultMatchSources, type AdultMatchSourceSelection } from './adult-matching-sources';

/**
 * 全局设置（zustand + localStorage 持久化）。
 * 旧版把 10+ 个零散 localStorage key 当作跨页面状态总线，这里统一为单一 store。
 */

export interface AppSettings {
  customAPIs: SourceConfig[];
  selectedKeys: string[];
  /** 用户优先选源设置，按规范化 URL 保存；false 也须覆盖源的默认值。 */
  sourcePreferences: Record<string, boolean>;
  yellowFilter: boolean;
  adultPageEnabled: boolean;
  adultContentFilters: AdultContentFilters;
  adultHiddenSections: AdultSection[];
  adultAutoMetadata: boolean;
  adultMetadataTaskIntervalSeconds: number;
  adultMatchSources: AdultMatchSourceSelection;
  /** H 自动补全链路：网页 Cookie 或 JavDB App API。 */
  adultMetadataChain: 'web' | 'app';
  adFilter: boolean;
  audioNormalization: AudioNormalizationSettings;
  doubanEnabled: boolean;
  /** 首页推荐数据源：豆瓣热门 / Bangumi 每日放送（免 key）/ 影视热榜（60s API） */
  recommendSource: 'douban' | 'bangumi' | 'hot-list';
  /** 用户是否在设置中主动选择过推荐数据源；为 false 时部署者的 DEFAULT_RECOMMEND_SOURCE 默认值可生效 */
  recommendSourceTouched: boolean;
  autoplayNext: boolean;
  /** 跳过片段：按归一化剧名持久化，详见 lib/skip-marks.ts */
  skipMarks: Record<string, SkipMark>;
  /**
   * 自动跳过标记的片段：片头/中段跳到片段末尾，片尾则直接结束本集。
   * 三类都是「标记区间 → 不播」，所以共用同一个开关；是否连播下一集仍由 autoplayNext 决定。
   */
  autoSkipSegments: boolean;
  imageProxyMode: 'direct' | 'proxy' | 'custom';
  /** 用户是否在设置中主动选择过封面图加载方式；为 false 时部署者的 DEFAULT_IMAGE_MODE 默认值可生效 */
  imageProxyModeTouched: boolean;
  customImageProxy: string;
}

/** 一次订阅同步导入的数量（点播 / 直播），用于列表内展示同步结果 */
export interface SubscriptionSyncCounts {
  vod: number;
  live: number;
}

/**
 * 数据源订阅：远程源列表（LibreTV-SourceList JSON 或 TVBOX 配置 JSON，由服务端自动识别），可一键同步更新。
 * 一份订阅同时下发点播源与直播源；老订阅只有点播源。订阅内容一律归一化为本站源结构，故存储层与格式无关。
 */
export interface SourceSubscription {
  url: string;
  /** 订阅列表自带名称 */
  name?: string;
  /** 上次同步成功时间 */
  lastSync?: number;
  /** 上次同步结果；undefined 表示尚未同步过 */
  lastStatus?: 'ok' | 'error';
  /** 上次同步的失败原因（lastStatus 为 error 时展示，保留到下次同步） */
  lastError?: string;
  /** 上次成功同步导入的数量统计 */
  lastCounts?: SubscriptionSyncCounts;
  /**
   * 整体开关：false 表示该订阅下的源暂不参与搜索。
   * 不改动各源自身的勾选状态、也不删除已导入的数据，因此随时可无损恢复。
   */
  enabled?: boolean;
  previousVod?: RemovedSourceSnapshot[];
  excludedVodUrls?: string[];
  local?: boolean;
  disabledVodGroups?: string[];
}

/** 删除点播源后的撤销快照 */
export interface RemovedSourceSnapshot {
  entry: SourceConfig;
  selected: boolean;
  check?: SourceCheckRecord;
  subscriptionUrl?: string;
}

/** 删除直播源后的撤销快照 */
export interface RemovedLiveSnapshot {
  entry: LiveSubscription;
  selected: boolean;
}

/** 直播源：远程 M3U 播放列表；可来自用户手动添加，也可来自统一订阅 */
export interface LiveSubscription {
  url: string;
  name?: string;
  /** 该订阅关联的 XMLTV 节目单地址 */
  epg?: string;
  /** 上次同步成功时间 */
  lastSync?: number;
  /**
   * 引用该直播源的订阅 URL 列表（多归属：同一 M3U 可被多个订阅共享引用）。
   * 空数组表示用户手动添加的源；删除某个订阅时只移除自己的归属，
   * 只要列表非空该源就保留。名称/EPG 以首次导入为准，缺失时由后续同步补齐，
   * 避免多个订阅互相覆盖。
   */
  fromSubscriptions: string[];
}

/** 直播最近观看条目（上限 20 条，按 url 去重） */
export interface LiveRecentEntry {
  url: string;
  name: string;
  logo?: string;
  group?: string;
  tvgId?: string;
  /** 来源订阅地址（用于回查 EPG） */
  epg?: string;
  /** 所属直播源地址（M3U 订阅 URL），删除订阅时按此清理；旧数据缺失则自然淘汰 */
  sourceUrl?: string;
  timestamp: number;
}

/** 测活结果有效期：6 小时内直接复用，过期后重新探测 */
export const LIVE_PROBE_TTL_MS = 6 * 60 * 60 * 1000;

/** 直播测活结果缓存条目（按流 URL 唯一标识） */
export interface LiveProbeEntry {
  ok: boolean;
  ms?: number;
  level?: 'segment' | 'manifest' | 'head';
  error?: string;
  /** 流编码（master playlist 的 CODECS 属性），用于提示 H.265 等不可解码情况 */
  codec?: string;
  /** 因超时失败（源可能只是慢），前端以琥珀色区分展示 */
  timedOut?: boolean;
  /** 分片吞吐估算（kbps）：低于阈值的源前端标记为「源限速」琥珀色 */
  kbps?: number;
  /** 测活时间戳（epoch ms），配合 TTL 判断有效性 */
  timestamp: number;
}

/** 订阅导入的源 key 前缀：sub_<hash36(url)>，实际 key 为 `${prefix}_${i}`，同步时按前缀整体替换 */
export function subKeyPrefix(url: string): string {
  let h = 5381;
  for (let i = 0; i < url.length; i++) h = ((h << 5) + h + url.charCodeAt(i)) >>> 0;
  return `sub_${h.toString(36)}`;
}

/**
 * 判断源 key 是否属于指定订阅。
 * 不能直接 startsWith(prefix)：两个不同订阅的 hash36 可能恰好互为前缀
 * （如 sub_1a 与 sub_1a2b），此时会误删/误替换另一个订阅的源。
 * key 的完整形态是 `${prefix}_${i}`，因此要求前缀后紧跟分隔符。
 */
export function keyBelongsToSubscription(key: string, prefix: string): boolean {
  return key === prefix || key.startsWith(`${prefix}_`);
}

/** 点播源自动停用阈值：连续失败/超时达到该次数即暂停该源参与搜索 */
export const SOURCE_DISABLE_THRESHOLD = 2;
/**
 * 自动停用阶梯（毫秒），按「第几次被自动停用」逐级加重：
 * 固定时长的问题是，彻底挂掉的源会每隔 30 分钟被重新试一次、每次都要白等一轮超时；
 * 而偶发的网络抖动又不该被长期惩罚，所以第 1 级保持得很轻。
 * 下标 i 对应第 i+1 次停用；超出数组长度则进入长期停用（permanent）。
 */
export const SOURCE_DISABLE_LADDER = [30 * 60 * 1000, 24 * 60 * 60 * 1000];

/** 一次「源被自动停用」的事件，供调用方按级别提示 */
export interface SourceDisableEvent {
  key: string;
  /** 本次是第几次被自动停用（从 1 起） */
  level: number;
  /** 是否已进入长期停用（阶梯用尽，需手动恢复） */
  permanent: boolean;
  /** 本次停用时长（毫秒）；长期停用时为 undefined */
  ttlMs?: number;
}

/** 点播源健康度条目（按 sourceKey），随搜索结果滚动更新 */
export interface SourceHealthEntry {
  ok: boolean;
  ms?: number;
  error?: string;
  timedOut?: boolean;
  /** 连续失败/超时次数；成功时归零 */
  failStreak: number;
  /** 命中阈值后的停用截止时间（epoch ms）；恢复成功后清除 */
  disabledUntil?: number;
  /** 累计的自动停用等级（决定惩罚时长）；每成功一次降一级 */
  disableCount?: number;
  /** 阶梯用尽后的长期停用：不设到期时间，只能由用户手动恢复 */
  permanent?: boolean;
  timestamp: number;
}

interface AppState extends AppSettings {
  /** 部署者通过 DEFAULT_SOURCES 环境变量预置的源（服务端下发，不持久化） */
  envSources: SourceConfig[];
  /** 已向用户展示过并自动勾选过的预置源 key（持久化：用户取消勾选后不再反复勾上） */
  envKeysSeen: string[];
  sourcePresetsSuppressed: boolean;
  /** Old preset definitions recovered locally and kept as user sources; handled keys prevent resurrection after deletion. */
  legacySourceKeysMigrated: string[];
  legacySourceRecoveryUnavailable: boolean;
  subscriptions: SourceSubscription[];
  /** —— 直播模块 —— */
  /** 部署者通过 DEFAULT_LIVE_SOURCES 预置的直播源（服务端下发，不持久化） */
  liveEnvSources: LiveSourceConfig[];
  /** 已出现过的预置直播源 key（持久化：用于「首次自动可见」去重） */
  liveEnvKeysSeen: string[];
  /** 用户直播源：手动添加的 M3U + 订阅导入的 M3U（后者带 fromSubscription） */
  liveSubscriptions: LiveSubscription[];
  /** 已启用的直播源（按订阅 URL 唯一标识，首次出现自动勾选） */
  liveSelectedUrls: string[];
  /** 收藏频道（按流 URL 唯一标识） */
  liveFavorites: string[];
  /** 最近观看频道（上限 20） */
  liveRecent: LiveRecentEntry[];
  /** 测活结果缓存（6 小时有效，跨会话持久化） */
  liveProbeResults: Record<string, LiveProbeEntry>;
  /** 点播源健康度（随搜索滚动更新，跨会话持久化） */
  sourceHealth: Record<string, SourceHealthEntry>;
  sourceChecks: Record<string, SourceCheckRecord>;
  vodSourceTags: VodSourceTags;
  applyHCategoryOverrides: (updates: Record<string, Record<string, AdultMediaSection | null>>) => void;
  vodSourceBindings: VodSourceBindings;
  setVodSourceBindings: (bindings: VodSourceBindings) => void;
  saveVodSourceTags: (
    updates: Record<string, VodSourceTagEdits>, newNames: string[], usage?: Record<string, VodCategoryUsageEdits>,
  ) => void;
  recordSourceChecks: (results: Record<string, SourceCheckRecord>) => void;
  /** 画质缓存（按 `sourceKey:vodId`）：播放实测与搜索时懒探测共用一份 */
  qualityMap: Record<string, QualityEntry>;
  /** 已出现过的 env 预置订阅 URL（持久化：用户删除后不再被自动加回） */
  envSubsSeen: string[];
  addCustomApi: (api: Omit<SourceConfig, 'key'> & { key?: string }) => void;
  updateCustomApi: (key: string, patch: Partial<SourceCheckTarget>) => SourceConfig | undefined;
  /** 删除点播源；返回被删快照供撤销，key 不存在时返回 null */
  removeCustomApi: (key: string) => RemovedSourceSnapshot | null;
  removeCustomApis: (keys: string[]) => number;
  /** 撤销删除；原 key 已被占用（如订阅重新同步占用）时放弃并返回 false */
  restoreCustomApi: (snapshot: RemovedSourceSnapshot) => boolean;
  toggleSourceSelected: (key: string) => void;
  setSourcePreferred: (key: string, preferred: boolean) => void;
  setSelectedKeys: (keys: string[]) => void;
  setEnvSources: (list: SourceConfig[]) => void;
  addSubscription: (url: string, name?: string, local?: boolean) => void;
  removeSubscription: (url: string) => void;
  /** 整体启用/停用某个订阅（停用只影响搜索时是否采用，不动各源的勾选状态） */
  setSubscriptionEnabled: (url: string, enabled: boolean) => void;
  setVodGroupEnabled: (url: string, group: string, enabled: boolean) => void;
  markSubscriptionSynced: (url: string, name?: string, counts?: SubscriptionSyncCounts) => void;
  /** 记录一次同步失败（保留该订阅与已导入的源，仅更新状态供列表展示） */
  markSubscriptionFailed: (url: string, error: string) => void;
  /** 用订阅内容整体替换该订阅名下的点播源，返回新增数量 */
  applySubscriptionSources: (subUrl: string, list: (Omit<SourceConfig, 'key'> & { enabled?: boolean })[], reviewed?: boolean) => number;
  restorePreviousSubscriptionVod: (subUrl: string) => boolean;
  /** 用订阅内容整体替换该订阅名下的直播源，返回新增数量 */
  applySubscriptionLive: (subUrl: string, list: SourceListPayload['liveSources']) => number;
  setLiveEnvSources: (list: LiveSourceConfig[]) => void;
  addLiveSubscription: (url: string, name?: string, epg?: string) => void;
  /** 删除直播源；返回被删快照供撤销，不存在时返回 null */
  removeLiveSubscription: (url: string) => RemovedLiveSnapshot | null;
  /** 撤销删除直播源（恢复条目与其启用状态） */
  restoreLiveSubscription: (snapshot: RemovedLiveSnapshot) => void;
  /** 更新直播源的名称/EPG（地址不可改：换地址等于换源，会影响启用状态与最近观看关联） */
  updateLiveSubscription: (url: string, patch: { name?: string; epg?: string }) => void;
  markLiveSynced: (url: string, name?: string, epg?: string) => void;
  toggleLiveSelected: (url: string) => void;
  /** 批量启停直播源：一次 set 完成，避免逐条 toggle 的 O(n) 次持久化 */
  toggleLiveSelectedMany: (urls: string[]) => void;
  toggleLiveFavorite: (channelUrl: string) => void;
  addLiveRecent: (entry: Omit<LiveRecentEntry, 'timestamp'>) => void;
  /** 删除单条最近观看（按流 URL） */
  removeLiveRecent: (channelUrl: string) => void;
  /** 清空最近观看 */
  clearLiveRecent: () => void;
  /** 合并写入测活结果，并顺带清理过期条目 */
  setLiveProbeResults: (entries: Record<string, LiveProbeEntry>) => void;
  clearLiveProbeResults: () => void;
  /**
   * 记录一次搜索的逐源健康度；连续失败/超时达到阈值即暂停该源参与搜索。
   * 停用时长按阶梯逐级加重（30 分钟 → 24 小时 → 长期停用），且每成功一次降一级：
   * 偶发抽风的源会自行回落，从未成功过的死源才会升到长期停用。
   * 不直接改 selectedKeys（用户勾选意图保留，且避免变更引用触发搜索重发），
   * 参与搜索与否由调用方经 isSourceDisabled 过滤。
   * 返回本次「新进入停用」的事件列表（供调用方按级别 toast 提示）。
   */
  recordSourceHealth: (outcomes: SourceSearchOutcome[]) => SourceDisableEvent[];
  /** 清除单个源的健康度记录（手动恢复入口） */
  clearSourceHealth: (key: string) => void;
  /**
   * 写入画质记录（播放实测与懒探测共用同一份缓存）。
   * 实测值优先级高于探测值：解析 m3u8 得到的只是源站声明的档位，
   * 播放时的 videoHeight 才是真实分辨率，实测一旦拿到就覆盖探测结果。
   */
  setQuality: (entries: Record<string, QualityEntry>) => void;
  /** 写入/更新一部剧的跳过片段（整体替换 segments，空数组表示清除） */
  setSkipMark: (key: string, segments: SkipSegment[]) => void;
  /** 本剧跳过总开关：关闭后保留标记但不生效 */
  setSkipMarkEnabled: (key: string, enabled: boolean) => void;
  /** 清除单部剧的跳过片段 */
  clearSkipMark: (key: string) => void;
  /** 清除全部跳过片段（设置面板的「清除全部」入口） */
  clearAllSkipMarks: () => void;
  markEnvSubsSeen: (urls: string[]) => void;
  updateSettings: (patch: Partial<Omit<AppSettings, 'customAPIs' | 'selectedKeys'>>) => void;
}

/** 全部可用直播源（预置 + 用户订阅）合并视图 */
export function allLiveSources(state: Pick<AppState, 'liveEnvSources' | 'liveSubscriptions'>): LiveSourceConfig[] {
  return [...state.liveEnvSources, ...state.liveSubscriptions.map((s) => ({ key: `sub_${s.url}`, name: s.name || s.url, url: s.url, epg: s.epg }))];
}

function mergeCategoryEvidence(previous: SourceCheckRecord['categories'], current: SourceCheckRecord['categories']) {
  if (!previous?.length || !current?.length) return current?.length ? current : previous;
  const categories = new Map([...previous, ...current].map(category =>
    [JSON.stringify([category.kind, category.typeId, category.name]), category]));
  return [...categories.values()];
}

/**
 * 节流写入的 localStorage 包装已抽至 persist-storage.ts（db.ts 的 importConfig
 * 需要在直接写盘前 flush 缓冲，而运行时依赖方向是 store → db，不能反向引用）。
 */

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      customAPIs: [],
      envSources: [],
      envKeysSeen: [],
      sourcePresetsSuppressed: false,
      legacySourceKeysMigrated: [],
      legacySourceRecoveryUnavailable: false,
      subscriptions: [],
      liveEnvSources: [],
      liveEnvKeysSeen: [],
      liveSubscriptions: [],
      liveSelectedUrls: [],
      liveFavorites: [],
      liveRecent: [],
      liveProbeResults: {},
      sourceHealth: {},
      sourceChecks: {},
      vodSourceTags: { names: [], assignments: {} },
      vodSourceBindings: DEFAULT_VOD_SOURCE_BINDINGS,
      setVodSourceBindings: (bindings) => set({ vodSourceBindings: normalizeVodSourceBindings(bindings, get().vodSourceTags.names) }),
      qualityMap: {},
      envSubsSeen: [],
      selectedKeys: [],
      sourcePreferences: {},
      yellowFilter: true,
      adultPageEnabled: false,
      adultContentFilters: defaultAdultContentFilters(),
      adultHiddenSections: [],
      adultAutoMetadata: true,
      adultMetadataTaskIntervalSeconds: H_METADATA_TASK_INTERVAL.default,
      adultMatchSources: {},
      adultMetadataChain: 'app',
      adFilter: true,
      audioNormalization: { ...DEFAULT_AUDIO_NORMALIZATION },
      doubanEnabled: true,
      recommendSource: 'hot-list',
      recommendSourceTouched: false,
      autoplayNext: true,
      skipMarks: {},
      // 自动跳过默认开启，但只有用户真正标记过片段才生效
      autoSkipSegments: true,
      // 直连优先：豆瓣封面有公共镜像 + 内置代理两级兜底（见 buildImageCandidates），
      // 默认省服务器流量；老用户保持已持久化的选择不受影响。
      // 部署者可用 DEFAULT_IMAGE_MODE=proxy 下发内置代理优先（最稳定，吃服务器流量）
      imageProxyMode: 'direct',
      imageProxyModeTouched: false,
      customImageProxy: '',

      addCustomApi: (api) => {
        const list = get().customAPIs;
        const entry: SourceConfig = { ...api, key: api.key || newImportedSourceKey() };
        set({
          customAPIs: [...list, entry],
          selectedKeys: [...get().selectedKeys, entry.key],
        });
      },

      updateCustomApi: (key, patch) => {
        const state = get();
        const previous = state.customAPIs.find(source => source.key === key);
        if (!previous) return;
        const addressChanged = !!patch.url && sourceIdentity(previous.url) !== sourceIdentity(patch.url);
        const owner = addressChanged && state.subscriptions.find(sub => keyBelongsToSubscription(key, subKeyPrefix(sub.url)));
        const updated: SourceConfig = addressChanged
          ? { key: newImportedSourceKey(owner ? subKeyPrefix(owner.url) : undefined), name: previous.name,
            url: patch.url!, preferred: previous.preferred, vodGroup: previous.vodGroup, ...patch }
          : { ...previous, ...patch };
        const preferences = { ...state.sourcePreferences };
        if (addressChanged) {
          const before = sourcePreferenceKey(previous.url), after = sourcePreferenceKey(updated.url);
          if (typeof preferences[before] === 'boolean' && typeof preferences[after] !== 'boolean') preferences[after] = preferences[before];
        }
        set({
          customAPIs: state.customAPIs.map(source => source.key === key ? updated : source),
          sourcePreferences: preferences,
          selectedKeys: state.selectedKeys.map(selected => selected === key ? updated.key : selected),
        });
        return updated;
      },

      removeCustomApi: (key) => {
        const state = get();
        const entry = state.customAPIs.find(source => source.key === key);
        if (!entry) return null;
        const selected = state.selectedKeys.includes(key);
        const owner = state.subscriptions.find(sub => keyBelongsToSubscription(key, subKeyPrefix(sub.url)));
        state.removeCustomApis([key]);
        return { entry, selected, subscriptionUrl: owner?.url };
      },

      removeCustomApis: (keys) => {
        const state = get(), requested = new Set(keys);
        const removed = state.customAPIs.filter(source => requested.has(source.key));
        if (!removed.length) return 0;
        const removedKeys = new Set(removed.map(source => source.key));
        set({
          customAPIs: state.customAPIs.filter(source => !removedKeys.has(source.key)),
          selectedKeys: state.selectedKeys.filter(key => !removedKeys.has(key)),
          subscriptions: state.subscriptions.map(sub => {
            const prefix = subKeyPrefix(sub.url);
            const excluded = removed.filter(source => keyBelongsToSubscription(source.key, prefix)).map(source => sourceIdentity(source.url));
            return excluded.length ? { ...sub, excludedVodUrls: [...new Set([...(sub.excludedVodUrls ?? []), ...excluded])] } : sub;
          }),
        });
        return removed.length;
      },

      restoreCustomApi: ({ entry, selected, subscriptionUrl }) => {
        const state = get();
        const address = sourceIdentity(entry.url);
        if ([...state.customAPIs, ...state.envSources].some(source => source.key === entry.key ||
          sourceIdentity(source.url) === address)) return false;
        const owner = subscriptionUrl ? state.subscriptions.find(sub => sub.url === subscriptionUrl) : undefined;
        if (subscriptionUrl && !owner) return false;
        set({
          customAPIs: [...state.customAPIs, entry],
          selectedKeys: selected ? [...state.selectedKeys, entry.key] : state.selectedKeys,
          subscriptions: owner ? state.subscriptions.map(sub => sub === owner
            ? { ...sub, excludedVodUrls: sub.excludedVodUrls?.filter(url => url !== address) }
            : sub) : state.subscriptions,
        });
        return true;
      },

      toggleSourceSelected: (key) => {
        const cur = get().selectedKeys;
        if (cur.includes(key)) {
          set({ selectedKeys: cur.filter((k) => k !== key) });
          return;
        }
        set({ selectedKeys: [...cur, key] });
      },

      setSourcePreferred: (key, preferred) => {
        const source = resolveSource(get(), key);
        if (source) set({ sourcePreferences: { ...get().sourcePreferences, [sourcePreferenceKey(source.url)]: preferred } });
      },

      setSelectedKeys: (keys) => set({ selectedKeys: keys }),

      setEnvSources: (list) => {
        if (get().sourcePresetsSuppressed) return;
        // 预置源首次出现时自动勾选（开箱即搜）；用户此后取消勾选不会被反复勾回
        const seen = new Set(get().envKeysSeen);
        const freshKeys = list.map((s) => s.key).filter((k) => !seen.has(k));
        set({
          envSources: list,
          envKeysSeen: [...get().envKeysSeen, ...freshKeys],
          selectedKeys: [...get().selectedKeys, ...freshKeys],
        });
      },

      addSubscription: (url, name, local) => {
        if (get().subscriptions.some((s) => s.url === url)) return;
        set({ subscriptions: [...get().subscriptions, { url, name, ...(local ? { local } : {}) }] });
      },

      removeSubscription: (url) => {
        const prefix = subKeyPrefix(url);
        // 多归属：删除订阅只移除自己的引用；仍被其他订阅共享的直播源保留，
        // 仅当没有任何订阅再引用时才移除条目（连同启用状态与最近观看，收藏始终保留）
        const orphanUrls = new Set(get().liveSubscriptions
          .filter(s => s.fromSubscriptions.length === 1 && s.fromSubscriptions[0] === url).map(s => s.url));
        set({
          subscriptions: get().subscriptions.filter((s) => s.url !== url),
          customAPIs: get().customAPIs.filter((a) => !keyBelongsToSubscription(a.key, prefix)),
          selectedKeys: get().selectedKeys.filter((k) => !keyBelongsToSubscription(k, prefix)),
          liveSubscriptions: get().liveSubscriptions.filter(s => !orphanUrls.has(s.url)).map(s => s.fromSubscriptions.includes(url)
            ? { ...s, fromSubscriptions: s.fromSubscriptions.filter(u => u !== url) } : s),
          liveSelectedUrls: get().liveSelectedUrls.filter((u) => !orphanUrls.has(u)),
          // 收藏的频道是用户主动留下的，删除订阅时保留；其余残留状态一并清理
          liveRecent: get().liveRecent.filter((r) => !r.sourceUrl || !orphanUrls.has(r.sourceUrl)),
        });
      },

      markSubscriptionSynced: (url, name, counts) => {
        set({
          subscriptions: get().subscriptions.map((s) =>
            s.url === url
              ? {
                  ...s,
                  lastSync: Date.now(),
                  name: name ?? s.name,
                  lastStatus: 'ok',
                  lastError: undefined,
                  lastCounts: counts ?? s.lastCounts,
                }
              : s
          ),
        });
      },

      setSubscriptionEnabled: (url, enabled) => {
        set({
          subscriptions: get().subscriptions.map((s) => (s.url === url ? { ...s, enabled } : s)),
        });
      },

      setVodGroupEnabled: (url, group, enabled) => {
        set(state => ({ subscriptions: state.subscriptions.map(sub => {
          if (sub.url !== url) return sub;
          const disabled = new Set(sub.disabledVodGroups ?? []);
          if (enabled) disabled.delete(group); else disabled.add(group);
          return { ...sub, disabledVodGroups: [...disabled] };
        }) }));
      },

      markSubscriptionFailed: (url, error) => {
        // 失败不清空已导入的源（旧数据保留），仅记录状态供列表展示
        set({
          subscriptions: get().subscriptions.map((s) =>
            s.url === url ? { ...s, lastStatus: 'error', lastError: error } : s
          ),
        });
      },

      applySubscriptionSources: (subUrl, list, reviewed = false) => {
        const state = get();
        const prefix = subKeyPrefix(subUrl);
        const subscription = state.subscriptions.find(sub => sub.url === subUrl);
        const excluded = new Set(subscription?.excludedVodUrls ?? []);
        // Manual sources and sources owned by other subscriptions keep their identity and opt-outs.
        const keptCustom = get().customAPIs.filter(source => !keyBelongsToSubscription(source.key, prefix));
        const outsideUrls = new Set([...keptCustom, ...get().envSources].map(source => sourceIdentity(source.url)));
        const prevOwned = get().customAPIs.filter(source => keyBelongsToSubscription(source.key, prefix));
        const previous = new Map(prevOwned.map(source => [sourceIdentity(source.url), source]));
        const occupied = new Set([...get().customAPIs, ...get().envSources].map(source => source.key));
        const seen = new Set<string>(), incoming: SourceConfig[] = [], toSelect: string[] = [];
        for (const source of list) {
          const url = sourceIdentity(source.url);
          if (outsideUrls.has(url) || seen.has(url) || (!reviewed && excluded.has(url))) continue;
          seen.add(url);
          const old = previous.get(url);
          let key = old?.key;
          if (!key) { do { key = newImportedSourceKey(prefix); } while (occupied.has(key)); occupied.add(key); }
          const { enabled, ...config } = source;
          incoming.push({ ...config, key, ...(old ? { preferred: old.preferred } : {}) });
          if (old ? state.selectedKeys.includes(old.key) : enabled !== false) toSelect.push(key);
        }
        const changed = prevOwned.length !== incoming.length || incoming.some(source => {
          const old = previous.get(sourceIdentity(source.url));
          return !old || old.name !== source.name || sourceCheckFingerprint(old) !== sourceCheckFingerprint(source) ||
            old.isAdult !== source.isAdult || old.vodGroup !== source.vodGroup;
        });
        set({
          customAPIs: [...keptCustom, ...incoming],
          selectedKeys: [...get().selectedKeys.filter((k) => !keyBelongsToSubscription(k, prefix)), ...toSelect],
          ...(reviewed && subscription ? { subscriptions: state.subscriptions.map(sub => sub === subscription ? {
            ...sub,
            excludedVodUrls: (sub.excludedVodUrls ?? []).filter(url => !seen.has(url)),
            previousVod: changed ? prevOwned.map(entry => ({ entry, selected: state.selectedKeys.includes(entry.key), check: state.sourceChecks[entry.key] })) : sub.previousVod,
          } : sub) } : {}),
        });
        return incoming.length;
      },

      restorePreviousSubscriptionVod: (url) => {
        const state = get(), subscription = state.subscriptions.find(sub => sub.url === url);
        if (!subscription?.previousVod) return false;
        const prefix = subKeyPrefix(url);
        const outside = state.customAPIs.filter(source => !keyBelongsToSubscription(source.key, prefix));
        const occupiedKeys = new Set([...outside, ...state.envSources].map(source => source.key));
        const occupiedUrls = new Set([...outside, ...state.envSources].map(source => sourceIdentity(source.url)));
        const current = new Map(state.customAPIs.filter(source => keyBelongsToSubscription(source.key, prefix)).map(source => [sourceIdentity(source.url), source]));
        const excluded = new Set(subscription.excludedVodUrls ?? []);
        const restored: SourceConfig[] = [], selected: string[] = [];
        const checks = { ...state.sourceChecks };
        for (const { entry, selected: wasSelected, check } of subscription.previousVod) {
          const identity = sourceIdentity(entry.url), existing = current.get(identity);
          if (excluded.has(identity) || occupiedUrls.has(identity) || occupiedKeys.has(entry.key)) continue;
          const key = existing?.key ?? entry.key;
          restored.push(existing ? { ...entry, key, preferred: existing.preferred } : entry);
          if (existing ? state.selectedKeys.includes(key) : wasSelected) selected.push(key);
          const fingerprint = sourceCheckFingerprint(entry);
          if (checks[key]?.fingerprint !== fingerprint && check?.fingerprint === fingerprint) checks[key] = check;
        }
        set({
          customAPIs: [...outside, ...restored],
          selectedKeys: [...state.selectedKeys.filter(key => !keyBelongsToSubscription(key, prefix)), ...selected],
          sourceChecks: checks,
          subscriptions: state.subscriptions.map(sub => sub === subscription ? {
            ...sub, previousVod: undefined, lastCounts: { vod: restored.length, live: sub.lastCounts?.live ?? 0 },
          } : sub),
        });
        return true;
      },

      applySubscriptionLive: (subUrl, list) => {
        const existing = get().liveSubscriptions;
        const byUrl = new Map(existing.map((s) => [s.url, s]));
        const nextByUrl = new Map<string, LiveSubscription>();
        const orphanUrls = new Set<string>();
        const newEnabledUrls: string[] = [];

        // 多归属：同一 M3U 可被多个订阅共享引用，仅追加归属而不重复导入条目；
        // 手动添加的源（无订阅归属）由用户完全掌控，订阅不接管。
        // 名称/EPG 以首次导入为准，缺失字段由后续同步补齐，避免多个订阅互相覆盖。
        for (const s of list) {
          const current = byUrl.get(s.url);
          if (!current) {
            nextByUrl.set(s.url, { url: s.url, name: s.name, epg: s.epg, fromSubscriptions: [subUrl] });
            if (s.enabled !== false) newEnabledUrls.push(s.url);
          } else if (current.fromSubscriptions.length === 0 || current.fromSubscriptions.includes(subUrl)) {
            nextByUrl.set(s.url, current);
          } else {
            nextByUrl.set(s.url, { ...current, fromSubscriptions: [...current.fromSubscriptions, subUrl] });
          }
        }
        // 不在本次列表中的条目：摘除本订阅的归属引用（远端已删即不再持有）——
        // 摘除后仍被其他订阅引用的降级为其引用；不再被任何订阅引用的订阅源随本次同步移除；
        // 手动添加的源（无订阅归属）由用户完全掌控，不受同步影响
        for (const s of existing) {
          if (nextByUrl.has(s.url)) continue;
          if (!s.fromSubscriptions.includes(subUrl)) {
            nextByUrl.set(s.url, s);
            continue;
          }
          const rest = s.fromSubscriptions.filter((u) => u !== subUrl);
          if (rest.length > 0) {
            nextByUrl.set(s.url, { ...s, fromSubscriptions: rest });
          } else {
            orphanUrls.add(s.url);
          }
        }

        // 仅首次出现的源自动启用；已存在的维持用户勾选（停用不会被同步反复勾回）

        set({
          liveSubscriptions: [...nextByUrl.values()],
          liveSelectedUrls: [
            ...new Set([
              ...get().liveSelectedUrls.filter((u) => !orphanUrls.has(u)),
              ...newEnabledUrls,
            ]),
          ],
          liveRecent: get().liveRecent.filter((r) => !r.sourceUrl || !orphanUrls.has(r.sourceUrl)),
        });
        // 返回本订阅实际持有的引用数（与订阅条目的「直播 N」计数口径一致）
        return [...nextByUrl.values()].filter((s) => s.fromSubscriptions.includes(subUrl)).length;
      },

      setLiveEnvSources: (list) => {
        if (get().sourcePresetsSuppressed) return;
        // 预置直播源首次出现时自动启用；用户此后停用不会被反复勾回
        const seen = new Set(get().liveEnvKeysSeen);
        const freshUrls = list.filter((s) => !seen.has(s.key)).map((s) => s.url);
        set({
          liveEnvSources: list,
          liveEnvKeysSeen: [...get().liveEnvKeysSeen, ...list.map((s) => s.key)],
          liveSelectedUrls: [...get().liveSelectedUrls, ...freshUrls],
        });
      },

      addLiveSubscription: (url, name, epg) => {
        const trimmed = url.trim();
        if (!trimmed || get().liveSubscriptions.some((s) => s.url === trimmed)) return;
        set({
          // 手动添加的源无订阅归属（fromSubscriptions 为空），订阅同步不会接管
          liveSubscriptions: [
            ...get().liveSubscriptions,
            { url: trimmed, name, epg, fromSubscriptions: [] },
          ],
          // 新添加的订阅默认启用
          liveSelectedUrls: [...new Set([...get().liveSelectedUrls, trimmed])],
        });
      },

      removeLiveSubscription: (url) => {
        const entry = get().liveSubscriptions.find((s) => s.url === url);
        if (!entry) return null;
        const selected = get().liveSelectedUrls.includes(url);
        set({
          liveSubscriptions: get().liveSubscriptions.filter((s) => s.url !== url),
          liveSelectedUrls: get().liveSelectedUrls.filter((u) => u !== url),
        });
        return { entry, selected };
      },

      restoreLiveSubscription: ({ entry, selected }) => {
        if (get().liveSubscriptions.some((s) => s.url === entry.url)) return;
        set({
          liveSubscriptions: [...get().liveSubscriptions, entry],
          liveSelectedUrls: selected
            ? [...new Set([...get().liveSelectedUrls, entry.url])]
            : get().liveSelectedUrls,
        });
      },

      updateLiveSubscription: (url, patch) => {
        set({
          liveSubscriptions: get().liveSubscriptions.map((s) => (s.url === url ? { ...s, ...patch } : s)),
        });
      },

      toggleLiveSelected: (url) => {
        const cur = get().liveSelectedUrls;
        set({
          liveSelectedUrls: cur.includes(url)
            ? cur.filter((u) => u !== url)
            : [...cur, url],
        });
      },

      // 批量启停：一次 set 替代 N 次逐条 toggle（每条都会触发一次完整 persist 序列化）
      toggleLiveSelectedMany: (urls) => {
        const cur = get().liveSelectedUrls;
        let next = cur;
        for (const url of urls) {
          next = next.includes(url) ? next.filter((u) => u !== url) : [...next, url];
        }
        set({ liveSelectedUrls: next });
      },

      markLiveSynced: (url, name, epg) => {
        set({
          liveSubscriptions: get().liveSubscriptions.map((s) =>
            s.url === url
              ? // 共享源可能被多个订阅先后同步：名称/EPG 以首次导入为准，仅缺失时补齐
                { ...s, lastSync: Date.now(), name: s.name ?? name, epg: s.epg ?? epg }
              : s
          ),
        });
      },

      toggleLiveFavorite: (channelUrl) => {
        const cur = get().liveFavorites;
        set({
          liveFavorites: cur.includes(channelUrl)
            ? cur.filter((u) => u !== channelUrl)
            : [...cur, channelUrl],
        });
      },

      addLiveRecent: (entry) => {
        const rest = get().liveRecent.filter((r) => r.url !== entry.url);
        set({ liveRecent: [{ ...entry, timestamp: Date.now() }, ...rest].slice(0, 20) });
      },

      removeLiveRecent: (channelUrl) => {
        set({ liveRecent: get().liveRecent.filter((r) => r.url !== channelUrl) });
      },

      clearLiveRecent: () => set({ liveRecent: [] }),

      setLiveProbeResults: (entries) => {
        const now = Date.now();
        // 合并新结果并顺带清理过期条目；内存态是唯一读取源，IndexedDB 仅作持久化
        const next: Record<string, LiveProbeEntry> = {};
        for (const [url, e] of Object.entries(get().liveProbeResults)) {
          if (now - e.timestamp < LIVE_PROBE_TTL_MS) next[url] = e;
        }
        for (const [url, e] of Object.entries(entries)) next[url] = e;
        set({ liveProbeResults: next });
        // 只落库本批新增（按键覆盖），过期行由 hydrateLiveProbeResults 启动时清理；
        // IndexedDB 不可用（隐私模式等）时静默放弃持久化，不影响本会话使用
        saveLiveProbeResults(entries).catch(() => {});
      },

      clearLiveProbeResults: () => {
        set({ liveProbeResults: {} });
        clearLiveProbeResultsDb().catch(() => {});
      },

      saveVodSourceTags: (updates, newNames, usage = {}) => {
        const state = get();
        const current = state.vodSourceTags;
        const options = vodTagOptions(current.names, newNames);
        const allowed = new Set(options.map(tag => tag.id));
        const assignments = { ...current.assignments };
        const additionalAssignments = { ...current.additionalAssignments };
        const excludedAssignments = { ...current.excludedAssignments };
        const installed = new Map([...state.envSources, ...state.customAPIs].map(source => [sourceIdentity(source.url), source]));
        for (const [url, edits] of Object.entries(updates)) {
          const source = installed.get(url);
          if (!source) continue;
          const manual = new Set(manualVodTags(current, url));
          const excluded = new Set(excludedAssignments[url] ?? []);
          for (const [key, selected] of Object.entries(edits)) {
            const tag = key as VodSourceTagId;
            if (!allowed.has(tag) || (tag === 'adult' && isFixedAdultSource(source))) continue;
            if (selected) {
              manual.add(tag);
              excluded.delete(tag);
            } else {
              manual.delete(tag);
              if (!tag.startsWith('custom:')) excluded.add(tag);
            }
          }
          const [first, ...additional] = manual;
          if (first) assignments[url] = first;
          else delete assignments[url];
          if (additional.length) additionalAssignments[url] = additional;
          else delete additionalAssignments[url];
          if (excluded.size) excludedAssignments[url] = [...excluded];
          else delete excludedAssignments[url];
        }
        const disabledCategories = { ...current.disabledCategories };
        for (const [url, edits] of Object.entries(usage)) {
          if (!installed.has(url)) continue;
          const disabled = new Set(disabledCategories[url] ?? []);
          for (const [key, enabled] of Object.entries(edits)) {
            const category = key as VodBindingTag;
            if (category !== 'unknown' && !allowed.has(category)) continue;
            if (enabled) disabled.delete(category);
            else disabled.add(category);
          }
          if (disabled.size) disabledCategories[url] = [...disabled];
          else delete disabledCategories[url];
        }
        set({ vodSourceTags: {
          ...current,
          names: options.slice(BUILT_IN_VOD_TAGS.length).map(tag => tag.name), assignments, additionalAssignments,
          excludedAssignments: Object.keys(excludedAssignments).length ? excludedAssignments : undefined,
          disabledCategories: Object.keys(disabledCategories).length ? disabledCategories : undefined,
        } });
      },

      applyHCategoryOverrides: updates => {
        const state = get();
        const hCategoryOverrides = { ...state.vodSourceTags.hCategoryOverrides };
        for (const [address, edits] of Object.entries(updates)) {
          const row = { ...hCategoryOverrides[address] };
          for (const [id, section] of Object.entries(edits)) {
            if (!/^\d{1,16}$/.test(id)) continue;
            if (section === 'movie' || section === 'anime') row[id] = section;
            else delete row[id];
          }
          if (Object.keys(row).length) hCategoryOverrides[address] = row;
          else delete hCategoryOverrides[address];
        }
        set({ vodSourceTags: { ...state.vodSourceTags, hCategoryOverrides } });
      },

      recordSourceChecks: (results) => {
        const state = get();
        const entries = [...state.customAPIs, ...state.envSources].flatMap(source => {
          const fingerprint = sourceCheckFingerprint(source);
          const previous = state.sourceChecks[source.key], current = results[source.key];
          const prior = previous?.fingerprint === fingerprint ? previous : undefined;
          const entry = current?.fingerprint === fingerprint && (!prior || current.checkedAt >= prior.checkedAt)
            ? { ...current,
              categories: current.categoryEvidence === 'catalog' && current.categories?.length
                ? current.categories : mergeCategoryEvidence(prior?.categories, current.categories),
              categoryEvidence: current.categories?.length && current.categoryEvidence === 'catalog' ? 'catalog' : prior?.categoryEvidence ?? current.categoryEvidence,
              catalogSamples: current.catalogSamples ?? prior?.catalogSamples,
              hMetadata: current.hMetadata ?? prior?.hMetadata,
              catalogFingerprint: current.catalogFingerprint ?? prior?.catalogFingerprint,
            }
            : prior;
          return entry?.fingerprint === fingerprint ? [[source.key, entry] as const] : [];
        });
        set({ sourceChecks: Object.fromEntries(entries.sort((a, b) => b[1].checkedAt - a[1].checkedAt).slice(0, 500)) });
      },

      recordSourceHealth: (outcomes) => {
        if (outcomes.length === 0) return [];
        const now = Date.now();
        const health: Record<string, SourceHealthEntry> = {};
        // 顺带清理陈旧条目：超过 7 天没再参与过搜索的源，其惩罚等级一并作废
        for (const [key, e] of Object.entries(get().sourceHealth)) {
          if (now - e.timestamp < 7 * 24 * 60 * 60 * 1000) health[key] = e;
        }
        const events: SourceDisableEvent[] = [];
        for (const o of outcomes) {
          const prev = health[o.sourceKey];
          // 停用期已过 → 上一次的连续失败已被「停用 + 恢复」打断，重新从 1 开始累计
          const interrupted = !!prev?.disabledUntil && prev.disabledUntil <= now;
          const failStreak = o.ok ? 0 : interrupted ? 1 : (prev?.failStreak ?? 0) + 1;
          // 成功一次即降一级（而非清零）：偶发抽风的源会自己降回来，
          // 从未成功过的死源才会一路升到长期停用
          const disableCount = o.ok
            ? Math.max(0, (prev?.disableCount ?? 0) - 1)
            : (prev?.disableCount ?? 0);
          // entry 覆盖旧记录：成功时停用标记随之消失（立即恢复）
          const entry: SourceHealthEntry = {
            ok: o.ok,
            ms: o.ms,
            error: o.error,
            timedOut: o.timedOut,
            failStreak,
            disableCount,
            timestamp: now,
          };
          if (!o.ok && failStreak >= SOURCE_DISABLE_THRESHOLD) {
            const alreadyDisabled = prev?.permanent === true || (prev?.disabledUntil ?? 0) > now;
            if (alreadyDisabled) {
              // 已在停用期内（正常不会参与搜索，此处仅作防御）：保持原等级与截止时间
              entry.disableCount = prev?.disableCount ?? disableCount;
              entry.disabledUntil = prev?.disabledUntil;
              entry.permanent = prev?.permanent;
            } else {
              // 第 N 次被停用 → 取阶梯第 N 级；阶梯用尽则进入长期停用
              const nextLevel = disableCount + 1;
              const ttlMs: number | undefined = SOURCE_DISABLE_LADDER[nextLevel - 1];
              entry.disableCount = nextLevel;
              if (ttlMs === undefined) {
                entry.permanent = true;
              } else {
                entry.disabledUntil = now + ttlMs;
              }
              events.push({ key: o.sourceKey, level: nextLevel, permanent: ttlMs === undefined, ttlMs });
            }
          }
          health[o.sourceKey] = entry;
        }
        set({ sourceHealth: health });
        return events;
      },

      clearSourceHealth: (key) => {
        const next = { ...get().sourceHealth };
        delete next[key];
        set({ sourceHealth: next });
      },

      markEnvSubsSeen: (urls) => {
        const seen = new Set(get().envSubsSeen);
        for (const u of urls) seen.add(u);
        set({ envSubsSeen: [...seen] });
      },

      setQuality: (entries) => {
        // 合并与淘汰规则见 mergeQualityEntries（纯函数，单独覆盖了优先级与 TTL 的单测）
        set({ qualityMap: mergeQualityEntries(get().qualityMap, entries) });
      },

      setSkipMark: (key, segments) => {
        const marks = get().skipMarks;
        // 空片段列表整条删除，持久化快照里不留空壳条目
        if (!segments || segments.length === 0) {
          if (!marks[key]) return;
          const rest = { ...marks };
          delete rest[key];
          set({ skipMarks: rest });
          return;
        }
        set({
          skipMarks: {
            ...marks,
            [key]: {
              segments,
              // 改片段不重置本剧总开关：用户可能只是修一条标错的边界
              enabled: marks[key]?.enabled ?? true,
              updatedAt: Date.now(),
            },
          },
        });
      },

      setSkipMarkEnabled: (key, enabled) => {
        const marks = get().skipMarks;
        const mark = marks[key];
        if (!mark || mark.enabled === enabled) return;
        set({ skipMarks: { ...marks, [key]: { ...mark, enabled, updatedAt: Date.now() } } });
      },

      clearSkipMark: (key) => {
        if (!get().skipMarks[key]) return;
        const rest = { ...get().skipMarks };
        delete rest[key];
        set({ skipMarks: rest });
      },

      clearAllSkipMarks: () => set({ skipMarks: {} }),

      updateSettings: (patch) => {
        if ('audioNormalization' in patch) patch = { ...patch, audioNormalization: normalizeAudioSettings(patch.audioNormalization) };
        if ('adultContentFilters' in patch) patch = { ...patch, adultContentFilters: normalizeAdultContentFilters(patch.adultContentFilters) };
        if ('adultMetadataTaskIntervalSeconds' in patch) patch = { ...patch,
          adultMetadataTaskIntervalSeconds: normalizeAdultMetadataTaskInterval(patch.adultMetadataTaskIntervalSeconds) };
        if ('adultMatchSources' in patch) patch = { ...patch, adultMatchSources: normalizeAdultMatchSources(patch.adultMatchSources) };
        // 用户主动修改推荐数据源 / 封面图加载方式时打上「已选择」标记：此后部署者的
        // DEFAULT_RECOMMEND_SOURCE / DEFAULT_IMAGE_MODE 默认值不再覆盖该用户的选择
        const touched = 'recommendSource' in patch;
        const imageTouched = 'imageProxyMode' in patch;
        set({
          ...patch,
          ...(touched ? { recommendSourceTouched: true } : null),
          ...(imageTouched ? { imageProxyModeTouched: true } : null),
        });
      },
    }),
    {
      name: PERSIST_KEY,
      // 节流写入：搜索 / 测活等高频 set 不再每次都整份序列化写盘
      storage: createJSONStorage(createThrottledStorage),
      // v1：直播源新增归属字段、最近观看新增 sourceUrl。
      // v2：直播源归属改为多引用（fromSubscription 单值 → fromSubscriptions 数组）。
      // v3：新增片头片尾标记与自动跳过开关（旧快照缺字段时补默认值）。
      // v4：片头/片尾双标记泛化为跳过片段 segments（opening/middle/ending）。
      // v5：标记新增本剧总开关 enabled。
      // v6：自动跳过由「片头 / 中段」合并为单一开关。
      // v7：片尾结束也并入同一开关（不再单独提供 autoSkipOutro）。
      // 此前未声明 version 的存量数据会被视为 v0 并走 migrate 补齐。
      version: 7,
      // New optional preferences do not rewrite old settings or rerun migrations.
      merge: (persisted, current) => {
        const settings = persisted as Partial<AppState> | undefined;
        const vodSourceTags = settings?.vodSourceTags ?? current.vodSourceTags;
        return { ...current, ...settings, vodSourceTags,
          vodSourceBindings: normalizeVodSourceBindings(settings?.vodSourceBindings, vodSourceTags.names),
          adultContentFilters: restoreAdultContentFilters(settings?.adultContentFilters),
          adultHiddenSections: ['short', 'movie', 'anime'].filter((section): section is AdultSection =>
            Array.isArray(settings?.adultHiddenSections) && settings.adultHiddenSections.includes(section as AdultSection)),
          adultAutoMetadata: settings?.adultAutoMetadata !== false,
          adultMetadataTaskIntervalSeconds: normalizeAdultMetadataTaskInterval(settings?.adultMetadataTaskIntervalSeconds),
          adultMatchSources: normalizeAdultMatchSources(settings?.adultMatchSources),
          adultMetadataChain: settings?.adultMetadataChain === 'web' ? 'web' : 'app',
          audioNormalization: normalizeAudioSettings(settings?.audioNormalization) };
      },
      migrate: (persisted, version) => {
        const state = { ...((persisted ?? {}) as Partial<AppState>) };
        if (!Array.isArray(state.liveRecent)) state.liveRecent = [];
        if (!Array.isArray(state.liveSubscriptions)) state.liveSubscriptions = [];

        // v3 的片头/片尾双标记 → v4 的 segments（纯函数，脏数据在内部丢弃）
        state.skipMarks = migrateSkipMarks(
          (state as unknown as { skipMarks?: unknown }).skipMarks
        );

        // 「自动跳过」只有一个开关，覆盖片头/中段/片尾（都是「标记区间 → 不播」）。
        // v3 autoSkipIntro / v4 autoSkipSegments / v5 autoSkipOpening / v5-v6 autoSkipOutro 统一归一：
        // 以「跳过」开关为准，其次才看旧的分项开关，都没有时按默认开启。
        const legacy = state as unknown as {
          autoSkipIntro?: unknown;
          autoSkipSegments?: unknown;
          autoSkipOpening?: unknown;
          autoSkipMiddle?: unknown;
          autoSkipOutro?: unknown;
        };
        if (typeof legacy.autoSkipSegments !== 'boolean') {
          state.autoSkipSegments =
            typeof legacy.autoSkipOpening === 'boolean'
              ? legacy.autoSkipOpening
              : typeof legacy.autoSkipIntro === 'boolean'
                ? legacy.autoSkipIntro
                : typeof legacy.autoSkipOutro === 'boolean'
                  ? legacy.autoSkipOutro
                  : true;
        }

        // 迁移完成后清掉旧字段，避免内存里同时存在两套语义
        for (const stale of ['autoSkipIntro', 'autoSkipOpening', 'autoSkipMiddle', 'autoSkipOutro']) {
          delete (state as unknown as Record<string, unknown>)[stale];
        }

        if (version < 2) {
          state.liveSubscriptions = state.liveSubscriptions.map((s) => {
            const legacy = s as LiveSubscription & { fromSubscription?: unknown };
            const fromSubscriptions = Array.isArray(legacy.fromSubscriptions)
              ? legacy.fromSubscriptions
              : typeof legacy.fromSubscription === 'string' && legacy.fromSubscription
                ? [legacy.fromSubscription]
                : [];
            // 显式构造以剔除旧的单值字段，避免新旧字段并存
            return {
              url: legacy.url,
              name: legacy.name,
              epg: legacy.epg,
              lastSync: legacy.lastSync,
              fromSubscriptions,
            };
          });
        }
        return state as AppState;
      },
      // envSources 由服务端每次下发，不进 localStorage；
      // liveProbeResults 体积大且写入频繁，持久化走 IndexedDB（db.ts liveProbe 表），不进 localStorage
      partialize: (s) => ({
        customAPIs: s.customAPIs,
        selectedKeys: s.selectedKeys,
        sourcePreferences: s.sourcePreferences,
        envKeysSeen: s.envKeysSeen,
        sourcePresetsSuppressed: s.sourcePresetsSuppressed,
        legacySourceKeysMigrated: s.legacySourceKeysMigrated,
        subscriptions: s.subscriptions,
        liveEnvKeysSeen: s.liveEnvKeysSeen,
        liveSubscriptions: s.liveSubscriptions,
        liveSelectedUrls: s.liveSelectedUrls,
        liveFavorites: s.liveFavorites,
        liveRecent: s.liveRecent,
        sourceHealth: s.sourceHealth,
        sourceChecks: s.sourceChecks,
        vodSourceTags: s.vodSourceTags,
        vodSourceBindings: s.vodSourceBindings,
        qualityMap: s.qualityMap,
        envSubsSeen: s.envSubsSeen,
        yellowFilter: s.yellowFilter,
        adultPageEnabled: s.adultPageEnabled,
        adultHiddenSections: s.adultHiddenSections,
        adultAutoMetadata: s.adultAutoMetadata,
        adultMetadataTaskIntervalSeconds: s.adultMetadataTaskIntervalSeconds,
        adultMatchSources: s.adultMatchSources,
        adultMetadataChain: s.adultMetadataChain,
        adultContentFilters: { ...s.adultContentFilters, presetApplied: true, presetVersion: ADULT_FILTER_PRESET_VERSION },
        adFilter: s.adFilter,
        audioNormalization: s.audioNormalization,
        doubanEnabled: s.doubanEnabled,
        recommendSource: s.recommendSource,
        recommendSourceTouched: s.recommendSourceTouched,
        autoplayNext: s.autoplayNext,
        skipMarks: s.skipMarks,
        autoSkipSegments: s.autoSkipSegments,
        imageProxyMode: s.imageProxyMode,
        imageProxyModeTouched: s.imageProxyModeTouched,
        customImageProxy: s.customImageProxy,
      }),
      // 同步 storage 会在模块加载时立即 rehydrate（早于 React hydration），
      // 一旦首屏渲染依赖持久化状态就会与 SSR 输出不一致。
      // 改为由 Providers 在挂载后手动 rehydrate。
      skipHydration: true,
    }
  )
);

/**
 * 从 IndexedDB 恢复测活缓存（Providers 挂载后、persist.rehydrate 之后调用）。
 * - 必须晚于 rehydrate：旧版本把 liveProbeResults 存在 localStorage 的设置快照里，
 *   rehydrate 会先把它读进内存，这里合并后一次性搬迁进 IndexedDB，快照随下次持久化自然瘦身；
 * - 顺带清理表中过期行；IndexedDB 不可用时静默跳过（本会话仍可测活，只是不缓存）。
 */
export async function hydrateLiveProbeResults(): Promise<void> {
  try {
    const now = Date.now();
    const stored = await loadLiveProbeResults();
    const merged: Record<string, LiveProbeEntry> = { ...useAppStore.getState().liveProbeResults, ...stored };
    const fresh: Record<string, LiveProbeEntry> = {};
    for (const [url, e] of Object.entries(merged)) {
      if (now - e.timestamp < LIVE_PROBE_TTL_MS) fresh[url] = e;
    }
    // 全量比对后整体覆写，同时覆盖「旧快照搬迁」与「表内过期行清理」两种情况
    await clearLiveProbeResultsDb();
    await saveLiveProbeResults(fresh);
    useAppStore.setState({ liveProbeResults: fresh });
  } catch {
    // 隐私模式 / IndexedDB 被禁用：放弃持久化，不影响内存态
  }
}

type VodSourceState = Pick<AppState, 'customAPIs' | 'envSources'> &
  Partial<Pick<AppState, 'sourcePreferences' | 'sourceChecks' | 'vodSourceTags' | 'vodSourceBindings' | 'adultPageEnabled'>>;
export type VodSourceSelectionState = VodSourceState &
  Pick<AppState, 'selectedKeys' | 'subscriptions'> & Partial<Pick<AppState, 'sourceHealth'>>;

/** 获取指定 key 的源配置；找不到时支持从 URL 参数兜底构造 */
export function resolveSource(
  store: VodSourceState,
  key: string,
  fallback?: { url?: string; detail?: string; name?: string }
): SourceConfig | undefined {
  const installed = store.customAPIs.find(source => source.key === key) ?? store.envSources.find(source => source.key === key);
  const found = installed && (!fallback?.url || sourceIdentity(installed.url) === sourceIdentity(fallback.url)) ? installed
    : fallback?.url ? { key, name: fallback.name || '自定义源', url: fallback.url, detail: fallback.detail } : undefined;
  if (!found) return undefined;
  const source = withSourcePreference(found, store.sourcePreferences);
  return store.vodSourceBindings && store.vodSourceTags
    ? withVodSourceBindings(source, store.vodSourceBindings, store.vodSourceTags, store.sourceChecks?.[key]) : source;
}

export function vodSourceAvailability(
  store: VodSourceSelectionState, source: SourceConfig, selected = store.selectedKeys.includes(source.key),
) {
  if (!selected) return 'source-off';
  if (isInDisabledSubscription(store, source.key)) return 'group-off';
  if (store.sourceHealth && isSourceDisabled({ sourceHealth: store.sourceHealth }, source.key)) return 'cooling';
  if (!validateSourceUrl(source.url)) return 'invalid';
  if ([undefined, 'movie', 'tv', 'anime'].some(kind => sourceSupportsKind(source, kind))) return 'available';
  if (!sourceSupportsKind(source, 'adult')) return 'no-category';
  return store.adultPageEnabled === false ? 'h-off' : 'available';
}

export function selectedVodSources(store: VodSourceSelectionState): SourceConfig[] {
  return [...new Set(store.selectedKeys)].flatMap(key => {
    const source = resolveSource(store, key);
    return source && vodSourceAvailability(store, source, true) === 'available' ? [source] : [];
  });
}

/**
 * 源当前是否处于自动停用期（连续超时/失败触发）。
 * 临时停用到期后此判断自然翻转为 false，即「到期自动恢复参与搜索」的懒实现；
 * 长期停用（阶梯用尽）没有到期时间，只有手动恢复（clearSourceHealth）才能解除。
 */
export function isSourceDisabled(
  state: Pick<AppState, 'sourceHealth'>,
  key: string,
  now = Date.now()
): boolean {
  const e = state.sourceHealth[key];
  if (!e) return false;
  return e.permanent === true || (!!e.disabledUntil && e.disabledUntil > now);
}

/**
 * 源是否来自一个被用户整体停用的订阅。
 * 与 isSourceDisabled 分开判断：一个是用户主动关的、一个是系统按连续失败关的，
 * 提示文案与恢复方式都不同，混在一起用户就看不懂源为什么不生效了。
 */
/**
 * 读取某「源 + 影片」的画质记录（直接查内存态，不订阅 store）。
 * 结果列表一次可能有十几张卡片 × 十几个来源，订阅整个 map 会让每次探测
 * 结果都触发所有卡片重渲染，因此只在展开面板 / 探测回调时用 getState 读。
 */
export function readQuality(sourceKey: string, vodId: string): QualityEntry | undefined {
  const entry = useAppStore.getState().qualityMap[qualityKey(sourceKey, vodId)];
  // 过期条目按「没有结论」处理：持久化回来后 TTL 只在写入时清理过，
  // 直接返回会让旧画质一直显示，且因为被认为已有结论而永远不重探
  return entry && isQualityEntryFresh(entry) ? entry : undefined;
}

/** 批量读取：一次拿多个「源 + 影片」的画质，避免逐个 getState */
export function readQualities(pairs: Array<{ sourceKey: string; vodId: string }>): Record<string, QualityEntry> {
  const map = useAppStore.getState().qualityMap;
  const out: Record<string, QualityEntry> = {};
  for (const p of pairs) {
    const key = qualityKey(p.sourceKey, p.vodId);
    const entry = map[key];
    if (entry && isQualityEntryFresh(entry)) out[key] = entry;
  }
  return out;
}

export function isInDisabledSubscription(
  state: Pick<AppState, 'subscriptions'> & Partial<Pick<AppState, 'customAPIs'>>,
  key: string
): boolean {
  const subscription = state.subscriptions.find(sub => keyBelongsToSubscription(key, subKeyPrefix(sub.url)));
  if (!subscription) return false;
  if (subscription.enabled === false) return true;
  if (!subscription.disabledVodGroups?.length || !state.customAPIs) return false;
  const source = state.customAPIs.find(row => row.key === key);
  return !!source && subscription.disabledVodGroups.includes(source.vodGroup ?? '');
}
