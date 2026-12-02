'use client';
import { HttpCachePanel } from './http-cache-panel';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Drawer } from './drawer';
import { ConfirmDialog } from './confirm-dialog';
import { Icon, type IconName } from './icon';
import { LiveSourceManager } from './live-source-manager';
import {
  SectionTitle,
  SelectRow,
  ToggleRow,
} from './settings-shared';
import { VodSourcesPanel } from './vod-sources-panel';
import { allLiveSources, isInDisabledSubscription, isSourceDisabled, resolveSource, useAppStore } from '@/lib/store';
import { withSourcePreference } from '@/lib/source-policy';
import type { SourceConfig } from '@/lib/types';
import { useToast } from './toast';
import { hostnameOf, validateSourceUrl } from '@/lib/utils';
import { exportConfig, importConfig } from '@/lib/db';
import { configBackupSummaryItems } from '@/lib/config-backup';
import { saveBeforeUpdate } from '@/lib/app-update';
import { ProfileLocationPanel } from './profile-location-panel';
import { ProfileCleanupPanel } from './profile-cleanup-panel';
import { copyToClipboard } from '@/lib/clipboard';
import { useAuth } from './auth';
import { api } from '@/lib/client-api';
import { BookSourcesPanel } from './books/book-sources';

/**
 * 设置抽屉：顶部两级导航。
 * - 一级按性质分组：源管理 / 偏好设置 / 数据；
 * - 二级为该分组下的具体面板，每次只渲染一类内容，避免源很多时长距离滚动。
 * 选中位置记忆到 localStorage，再次打开回到上次所在面板。
 */

type PrimaryTab = 'sources' | 'prefs' | 'data';
type SecondaryTab = 'vod' | 'live' | 'share' | 'books' | 'playback' | 'image' | 'home' | 'io';

const PRIMARY_TABS: { id: PrimaryTab; label: string; icon: IconName }[] = [
  { id: 'sources', label: '源管理', icon: 'link' },
  { id: 'prefs', label: '偏好设置', icon: 'gear' },
  { id: 'data', label: '数据', icon: 'download' },
];

const SECONDARY_TABS: Record<PrimaryTab, { id: SecondaryTab; label: string }[]> = {
  sources: [
    { id: 'vod', label: '点播源' },
    { id: 'live', label: '直播源' },
    { id: 'books', label: '书源' },
    { id: 'share', label: '导出与分享' },
  ],
  prefs: [
    { id: 'playback', label: '播放与过滤' },
    { id: 'image', label: '封面图加载' },
    { id: 'home', label: '首页与内容' },
  ],
  data: [{ id: 'io', label: '配置导入导出' }],
};

const TAB_STORAGE_KEY = 'libretv-settings-tab';
const OPEN_SETTINGS = 'yytv:open-settings';
type SettingsTarget = 'profile-cleanup';

export function openSettings(target?: SettingsTarget) {
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS, { detail: target }));
}

export function SourceManagerDrawer() {
  const [open, setOpen] = useState(false);
  const [focusCleanup, setFocusCleanup] = useState(false);
  const cleanupScanButton = useRef<HTMLButtonElement>(null);
  const onClose = useCallback(() => setOpen(false), []);
  const tabsId = useId();
  const panelId = `${tabsId}-panel`;
  const [primary, setPrimary] = useState<PrimaryTab>('sources');
  const [secondary, setSecondary] = useState<Record<PrimaryTab, SecondaryTab>>({
    sources: 'vod',
    prefs: 'playback',
    data: 'io',
  });

  // 挂载后读取上次位置（不在渲染期读 localStorage，避免 SSR/hydration 不一致）
  useEffect(() => {
    try {
      const raw = localStorage.getItem(TAB_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        primary?: PrimaryTab;
        secondary?: Partial<Record<PrimaryTab, SecondaryTab | 'subs'>>;
      };
      // 旧版把「数据源订阅」放在「数据」下，现已迁至「源管理」：自动重定向到新位置
      const migratedSubs = saved.secondary?.data === 'subs';
      const targetPrimary = migratedSubs && saved.primary === 'data' ? 'sources' : saved.primary;
      if (targetPrimary && SECONDARY_TABS[targetPrimary]) setPrimary(targetPrimary);
      setSecondary((prev) => {
        const next = { ...prev };
        if (migratedSubs || saved.secondary?.sources === 'subs') next.sources = 'vod';
        for (const key of Object.keys(SECONDARY_TABS) as PrimaryTab[]) {
          const v = saved.secondary?.[key];
          if (v && v !== 'subs' && SECONDARY_TABS[key].some((t) => t.id === v)) next[key] = v;
        }
        return next;
      });
    } catch {
      /* 本地记录损坏时忽略，回到默认面板 */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(TAB_STORAGE_KEY, JSON.stringify({ primary, secondary }));
    } catch {
      /* 隐私模式等无法写入时忽略 */
    }
  }, [primary, secondary]);

  useEffect(() => {
    const show = (event: Event) => {
      const cleanup = (event as CustomEvent<SettingsTarget | undefined>).detail === 'profile-cleanup';
      setFocusCleanup(cleanup);
      if (cleanup) setPrimary('data');
      setOpen(true);
    };
    window.addEventListener(OPEN_SETTINGS, show);
    return () => window.removeEventListener(OPEN_SETTINGS, show);
  }, []);

  const current = secondary[primary];

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="设置"
      className="settings-drawer"
      width="max-w-[560px]"
      resetScrollKey={current}
      initialFocusRef={focusCleanup ? cleanupScanButton : undefined}
      subheader={
        <div className="settings-navigation">
          <TabRow tabs={PRIMARY_TABS} value={primary} onChange={setPrimary} variant="primary" ariaLabel="设置分类" idPrefix={`${tabsId}-primary`} panelId={panelId} />
          {/* 分组下只有一项时无需二级导航，直接展示该面板 */}
          {SECONDARY_TABS[primary].length > 1 && (
            <TabRow
              tabs={SECONDARY_TABS[primary]}
              value={current}
              onChange={(id) => setSecondary((prev) => ({ ...prev, [primary]: id }))}
              variant="secondary"
              ariaLabel="设置项"
              idPrefix={`${tabsId}-secondary`}
              panelId={panelId}
            />
          )}
        </div>
      }
    >
      <div role="tabpanel" id={panelId} aria-labelledby={SECONDARY_TABS[primary].length > 1 ? `${tabsId}-secondary-${current}` : `${tabsId}-primary-${primary}`}>
      {current === 'vod' && open && <VodSourcesPanel />}
      {current === 'live' && <LiveSourceManager />}
      {current === 'playback' && <PlaybackPanel />}
      {current === 'image' && <ImagePanel />}
      {current === 'home' && <HomePanel />}
      {current === 'share' && <SourceSharing />}
      {current === 'books' && <BookSourcesPanel />}
      {current === 'io' && <div className="settings-data-sections"><ProfileLocationPanel /><ProfileCleanupPanel scanButtonRef={cleanupScanButton} /><HttpCachePanel /><ConfigIoPanel /></div>}
      </div>
    </Drawer>
  );
}

/** 一级/二级导航条（role=tablist，左右方向键切换） */
function TabRow<T extends string>({
  tabs,
  value,
  onChange,
  variant,
  ariaLabel,
  idPrefix,
  panelId,
}: {
  tabs: { id: T; label: string; icon?: IconName }[];
  value: T;
  onChange: (id: T) => void;
  variant: 'primary' | 'secondary';
  ariaLabel: string;
  idPrefix: string;
  panelId: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`settings-tabs settings-tabs-${variant}`}
      onKeyDown={(e) => {
        if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const idx = tabs.findIndex(t => t.id === value);
        const next = tabs[e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length].id;
        onChange(next); document.getElementById(`${idPrefix}-${next}`)?.focus();
      }}
    >
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            id={`${idPrefix}-${t.id}`}
            role="tab"
            aria-selected={active}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            className="settings-tab"
            onClick={() => onChange(t.id)}
          >
            {t.icon && <Icon name={t.icon} />}
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

// —— 偏好设置面板 ——

function PlaybackPanel() {
  const store = useAppStore();
  const { toast } = useToast();
  const [clearMarksOpen, setClearMarksOpen] = useState(false);
  const markCount = Object.keys(store.skipMarks).length;
  return (
    <section>
      <SectionTitle title="播放与过滤" />
      <div>
        <ToggleRow
          label="广告切片过滤"
          description="自动更新识别规则，结合切片时间戳过滤广告；无法确认的片段保留，播放异常时恢复原始视频"
          checked={store.adFilter}
          onChange={(v) => store.updateSettings({ adFilter: v })}
        />
        <ToggleRow
          label="自动连播"
          description="单集播放结束后自动播放下一集"
          checked={store.autoplayNext}
          onChange={(v) => store.updateSettings({ autoplayNext: v })}
        />
        <ToggleRow
          label="自动跳过片段"
          description="需先在播放页「跳过标记」设置片头、中段或片尾的时间范围，之后自动跳过；关闭时只显示手动跳过按钮。片尾跳过后是否播放下一集由「自动连播」决定"
          checked={store.autoSkipSegments}
          onChange={(v) => store.updateSettings({ autoSkipSegments: v })}
        />
      </div>

      {markCount > 0 && (
        <div className="flex items-center justify-between gap-3 pt-3 mt-3 border-t border-line">
          <div className="min-w-0">
            <div className="text-sm text-content">跳过片段标记</div>
            <div className="text-xs text-faint">已记录 {markCount} 部；在播放页「跳过标记」中设置，可逐剧关闭</div>
          </div>
          <button className="btn-ghost btn-sm shrink-0" onClick={() => setClearMarksOpen(true)}>
            清除全部
          </button>
        </div>
      )}

      <ConfirmDialog
        open={clearMarksOpen}
        danger
        title="清除全部跳过片段？"
        message={`将删除已记录的 ${markCount} 部剧的跳过片段，之后播放不再自动跳过；可重新在播放页标记。`}
        confirmLabel="清除全部"
        onCancel={() => setClearMarksOpen(false)}
        onConfirm={() => {
          store.clearAllSkipMarks();
          setClearMarksOpen(false);
          toast('已清除全部跳过片段标记', 'success');
        }}
      />

    </section>
  );
}

function ImagePanel() {
  const store = useAppStore();
  const mode = store.imageProxyMode;
  const description: Record<'direct' | 'proxy' | 'custom', string> = {
    direct: '原站直连；豆瓣封面自动换公共镜像，仍失败回退内置代理。最省服务器流量',
    proxy: '封面优先经本站服务器转发并伪装来源，失败自动回退公共镜像/直连。最稳定，消耗服务器流量',
    custom: '使用你填写的模板转发封面图',
  };
  return (
    <section>
      <SectionTitle title="封面图加载" />
      <div className="space-y-2">
        <SelectRow
          label="加载方式"
          value={mode}
          description={description[mode]}
          onChange={(v) => store.updateSettings({ imageProxyMode: v as 'direct' | 'proxy' | 'custom' })}
          options={[
            { value: 'direct', label: '直连优先', hint: '最省服务器流量' },
            { value: 'proxy', label: '内置代理', hint: '最稳定' },
            { value: 'custom', label: '自定义', hint: '自建转发模板' },
          ]}
        />
        {mode === 'custom' && <CustomProxyInput />}
      </div>
    </section>
  );
}

/**
 * 自定义代理模板输入：本地即时回显 + 300ms 防抖写 store。
 * 直接每次按键写 store 会让全站封面 URL 重算并触发一轮图片重载（模板输入时缩略图持续闪烁）。
 */
function CustomProxyInput() {
  const value = useAppStore((s) => s.customImageProxy);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [draft, setDraft] = useState(value);

  // 外部值变化（如导入配置）时同步回显
  useEffect(() => setDraft(value), [value]);

  useEffect(() => {
    if (draft === value) return;
    const timer = setTimeout(() => updateSettings({ customImageProxy: draft }), 300);
    return () => clearTimeout(timer);
  }, [draft, value, updateSettings]);

  return (
    <input
      className="input w-full"
      aria-label="自定义代理模板"
      placeholder="代理模板，如 https://p.example.com/?url={url}"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
    />
  );
}

function HomePanel() {
  const store = useAppStore();
  return (
    <section>
      <SectionTitle title="首页与内容过滤" />
      <div className="space-y-3">
        <ToggleRow
          label="首页推荐"
          description="在首页展示推荐内容"
          checked={store.doubanEnabled}
          onChange={(v) => store.updateSettings({ doubanEnabled: v })}
        />
        <ToggleRow label="显示 H 分页" checked={store.adultPageEnabled}
          onChange={adultPageEnabled => store.updateSettings({ adultPageEnabled })} />
        <p className="text-xs text-faint">首页按电影、剧集、动漫聚合影视榜单、豆瓣与 Bangumi，可筛选来源、年份、地区、题材和独立评分，自动记住各分类的筛选。</p>
      </div>
    </section>
  );
}

// —— 数据面板 ——

function SourceSharing() {
  const store = useAppStore();
  const { toast } = useToast();

  // 发布状态：进行中 + 上一次的发布结果（链接、粘贴板来源与条数）
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<{
    url: string;
    provider: string;
    sources: number;
    liveSources: number;
  } | null>(null);

  /**
   * 发布当前「已勾选启用」的源：只把真正在参与搜索的源发出去
   * （未勾选的、以及被自动停用的都排除）。注意这与「导出数据源」的全量语义不同。
   */
  const publish = async () => {
    const seen = new Set<string>();
    const sources = store.selectedKeys
      .map((key) => resolveSource(store, key))
      .filter((s): s is SourceConfig => !!s && validateSourceUrl(s.url) && !isSourceDisabled(store, s.key) && !isInDisabledSubscription(store, s.key))
      .filter((s) => {
        const key = s.url.replace(/\/+$/, '');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map(({ name, url }) => ({ name, url }));

    const liveSeen = new Set<string>();
    const liveSources = allLiveSources(store)
      .filter((s) => store.liveSelectedUrls.includes(s.url))
      .filter((s) => {
        if (liveSeen.has(s.url)) return false;
        liveSeen.add(s.url);
        return true;
      })
      .map(({ name, url, epg }) => ({ name: name || hostnameOf(url), url, epg }));

    if (sources.length === 0 && liveSources.length === 0) {
      toast('没有已勾选启用的源可发布', 'warning');
      return;
    }

    setPublishing(true);
    try {
      const result = await api.publishSourceList({ name: 'LibreTV-SourceList', sources, liveSources });
      setPublished(result);
      toast(`已发布 ${result.sources} 个点播源、${result.liveSources} 个直播源到 ${result.provider}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : '发布失败', 'error');
    } finally {
      setPublishing(false);
    }
  };

  const copyPublished = () => {
    if (!published) return;
    copyToClipboard(published.url).then((ok) =>
      ok ? toast('订阅链接已复制', 'success') : toast('复制失败，请手动选中复制', 'warning'),
    );
  };

  const exportSources = () => {
    const all = [...store.envSources, ...store.customAPIs].map(source => withSourcePreference(source, store.sourcePreferences));
    const seen = new Set<string>();
    const sources = all
      .filter((s) => {
        const u = s.url.replace(/\/+$/, '');
        if (seen.has(u)) return false;
        seen.add(u);
        return true;
      })
      .map(({ key, name, url, detail, isAdult, scope, preferred, vodGroup }) => ({ name, url, detail, isAdult, scope, preferred, vodGroup, enabled: store.selectedKeys.includes(key) }));

    // 直播源：预置 + 手动 + 订阅导入，按 URL 去重
    const liveSeen = new Set<string>();
    const liveSources = [...store.liveEnvSources, ...store.liveSubscriptions]
      .filter((s) => {
        if (liveSeen.has(s.url)) return false;
        liveSeen.add(s.url);
        return true;
      })
      .map(({ name, url, epg }) => ({ name: name || hostnameOf(url), url, epg }));

    const payload = { name: 'YYTV-SourceList', version: 2, exportedAt: Date.now(), sources, liveSources };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `YYTV-SourceList_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`已导出 ${sources.length} 个点播源、${liveSources.length} 个直播源，托管后即可被他人订阅`, 'success');
  };

  return (
    <section>
      <SectionTitle
        title="导出与分享"
        extra={
          <div className="settings-actions">
            <button
              className="btn-ghost btn-sm"
              onClick={exportSources}
              disabled={
                store.customAPIs.length + store.envSources.length + store.liveSubscriptions.length + store.liveEnvSources.length ===
                0
              }
            >
              导出数据源
            </button>
            <button
              className="btn-ghost btn-sm"
              onClick={() => void publish()}
              disabled={publishing}
              title="把当前已勾选启用的源上传到公开粘贴板，生成可直接订阅的链接"
            >
              {publishing ? '发布中…' : '发布为链接'}
            </button>
          </div>
        }
      />

      {/* 发布结果：链接公开可读、粘贴板也可能随时清理，这些风险直接写在这里而不是只在 toast 里闪一下 */}
      {published && (
        <div className="mb-3 rounded-lg border border-line bg-chip/60 p-2.5">
          <div className="flex items-center gap-1.5">
            <input
              readOnly
              value={published.url}
              className="input flex-1 min-w-0 !py-1.5 text-xs"
              aria-label="已发布的订阅地址"
              onFocus={(e) => e.currentTarget.select()}
            />
            <button className="btn-ghost btn-sm shrink-0" onClick={copyPublished}>
              复制
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-faint leading-relaxed">
            已发布到 {published.provider}（{published.sources} 个点播源、{published.liveSources} 个直播源）。
            链接内容公开可读，粘贴板也可能随时清理——长期使用建议自行托管。
          </p>
        </div>
      )}

    </section>
  );
}

/** 配置导入导出（导出受登录门控；导入前先解析预览再确认，避免误覆盖） */
function ConfigIoPanel() {
  const { toast } = useToast();
  const { verified, openLogin } = useAuth();
  const [pending, setPending] = useState<{ file: File; items: string[] } | null>(null);
  const importFile = useRef<HTMLInputElement>(null);

  const doExport = async () => {
    if (verified === false) {
      openLogin();
      return;
    }
    try {
      await saveBeforeUpdate();
      const json = await exportConfig();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `YYTV-Settings_${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('配置已导出', 'success');
    } catch {
      toast('导出失败', 'error');
    }
  };

  const pickImport = async (file: File) => {
    try {
      const items = configBackupSummaryItems(await file.text());
      setPending({ file, items });
    } catch (err) {
      toast(err instanceof Error ? err.message : '导入失败', 'error');
    }
  };

  const confirmImport = async () => {
    if (!pending) return;
    try {
      await saveBeforeUpdate();
      await importConfig(await pending.file.text());
      await useAppStore.persist.rehydrate();
      setPending(null);
      toast('配置导入成功，即将刷新页面', 'success');
      setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      toast(err instanceof Error ? err.message : '导入失败', 'error');
    }
  };

  return (
    <section>
      <SectionTitle title="配置导入导出" />
      <p className="mb-3 text-sm leading-relaxed text-muted">备份数据源、订阅、偏好设置、关注列表、观看历史与每一集的播放进度。</p>
      <div className="settings-actions">
        <button type="button" className="btn-ghost" onClick={doExport}>导出配置</button>
        <button type="button" className="btn-ghost" onClick={() => importFile.current?.click()}>导入配置</button>
        <input
          type="file"
          ref={importFile}
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            if (file) void pickImport(file);
            e.currentTarget.value = '';
          }}
        />
      </div>

      {/* 导入前分项展示资料范围及合并规则。 */}
      <ConfirmDialog
        open={pending !== null}
        title="导入配置与观看资料？"
        message={pending ? (
          <div className="config-import-preview">
            <p className="font-medium text-content">备份内容</p>
            <ul className="config-import-contents">
              {pending.items.map((item) => <li key={item}>{item}</li>)}
            </ul>
            <p className="font-medium text-content">导入规则</p>
            <ul className="config-import-rules">
              <li>偏好设置按备份恢复。</li>
              <li>关注、历史和进度合并，重复记录保留较新的观看进度。</li>
              <li>观看历史保留最近 100 条。</li>
              <li>备份未包含的资料保持不变。</li>
              <li>导入成功后自动刷新页面。</li>
            </ul>
          </div>
        ) : undefined}
        confirmLabel="确认导入"
        onCancel={() => setPending(null)}
        onConfirm={confirmImport}
      />
    </section>
  );
}
