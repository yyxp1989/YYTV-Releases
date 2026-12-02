'use client';

import { useRef, useState } from 'react';
import { isAnimeOnlySource, sourceIdentity, withSourcePreference } from '@/lib/source-policy';
import { isInDisabledSubscription, isSourceDisabled, keyBelongsToSubscription, subKeyPrefix, useAppStore } from '@/lib/store';
import { BUILT_IN_VOD_TAGS, manualVodTags, matchingSourceCheck, sourceVodTags, vodTagOptions, type VodSourceFilter } from '@/lib/vod-source-tags';
import type { SourceCheckRecord, SourceConfig } from '@/lib/types';
import { cn, hostnameOf, validateSourceUrl } from '@/lib/utils';
import { Dropdown } from './dropdown';
import { ConfirmDialog } from './confirm-dialog';
import { Icon } from './icon';
import { HealthBadge, SearchInput, Switch, ToggleRow } from './settings-shared';
import { EmptyState } from './states';
import { useToast } from './toast';
import { useSourceProbe } from './use-source-probe';
import { VodSourceBindingsDialog } from './vod-source-bindings';
import { VodSourceClassification } from './vod-source-classification';
import { useVodSourceImport, VodCheckProgress, VodCheckStatus, VodSourceImport } from './vod-source-import';

const FILTERS = [
  { id: 'all', name: '所有状态' },
  { id: 'enabled', name: '已启用' },
  { id: 'preferred', name: '优先源' },
  { id: 'disabled', name: '已停用' },
  { id: 'attention', name: '需检查' },
  { id: 'unchecked', name: '未检测' },
] as const;
type Filter = (typeof FILTERS)[number]['id'];
const UNCATEGORIZED = { id: 'unknown', name: '待分类' } as const;
type Kind = VodSourceFilter;
type CategoryKind = Exclude<Kind, 'all'>;
type PendingAction = { kind: 'remove'; keys: string[] } | { kind: 'unsubscribe' | 'rollback'; url: string; name: string };

export function VodSourcesPanel() {
  const store = useAppStore();
  const { toast } = useToast();
  const importer = useVodSourceImport();
  const checks = useSourceProbe();
  const importArea = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState('');
  const [managing, setManaging] = useState(false);
  const [proposed, setProposed] = useState<Set<string>>(() => new Set());
  const [groupManagement, setGroupManagement] = useState(false);
  const [groupFilter, setGroupFilter] = useState('all');
  const [category, setCategory] = useState<Kind>('all');
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [bindingOpen, setBindingOpen] = useState(false);
  const [classificationKeys, setClassificationKeys] = useState<string[]>([]);

  const all = [...store.envSources, ...store.customAPIs].map(source => withSourcePreference(source, store.sourcePreferences));
  const customKeys = new Set(store.customAPIs.map(source => source.key));
  const selectedKeys = new Set(store.selectedKeys);
  const q = query.trim().toLowerCase();
  const options = [...vodTagOptions(store.vodSourceTags.names), UNCATEGORIZED];
  const tagNames = new Map(options.map(({ id, name }) => [id, name]));
  const diagnostics = (row: SourceConfig) => matchingSourceCheck(row, store.sourceChecks[row.key]);
  const manualTags = (row: SourceConfig) => manualVodTags(store.vodSourceTags, sourceIdentity(row.url)).filter(tag => tagNames.has(tag));
  const manualLabels = (row: SourceConfig) => manualTags(row).flatMap(tag => tagNames.get(tag) ?? []);
  const kinds = new Map(all.map(row => [row.key, sourceVodTags(row, store.sourceChecks[row.key], manualTags(row))]));
  const unknown = all.filter(row => kinds.get(row.key)?.has('unknown'));
  const classificationKeysSet = new Set(classificationKeys);
  const classificationSources = [...new Map(all.filter(row => classificationKeysSet.has(row.key))
    .map(row => [sourceIdentity(row.url), row])).values()];
  const enabled = (row: SourceConfig) => selectedKeys.has(row.key) && !(row.isAdult && store.yellowFilter && !store.adultPageEnabled) &&
    !isSourceDisabled(store, row.key) && !isInDisabledSubscription(store, row.key);
  const matches = (row: SourceConfig, groupName = '') => {
    const result = diagnostics(row);
    const labels = [...new Set([...(result?.categories?.map(category => category.name) ?? []), ...manualLabels(row)])];
    return (!q || [row.name, row.url, groupName, ...labels].some(value => value.toLowerCase().includes(q))) &&
      (filter === 'all' || filter === 'enabled' && enabled(row) || filter === 'disabled' && !enabled(row) ||
        filter === 'preferred' && row.preferred || filter === 'unchecked' && !result || filter === 'attention' && (!!result && result.status !== 'playable' || isSourceDisabled(store, row.key)));
  };

  const sorted = all.sort((a, b) => Number(b.preferred === true) - Number(a.preferred === true));

  const groups = store.subscriptions.flatMap(subscription => {
    const prefix = subKeyPrefix(subscription.url);
    const label = subscription.name || hostnameOf(subscription.url);
    const owned = sorted.filter(row => keyBelongsToSubscription(row.key, prefix));
    const byName = new Map<string, SourceConfig[]>();
    for (const row of owned) {
      const name = row.vodGroup ?? '';
      const group = byName.get(name);
      if (group) group.push(row); else byName.set(name, [row]);
    }
    if (!byName.size) byName.set('', []);
    const nested = byName.size > 1 || !byName.has('');
    return [...byName].map(([group, rows], index) => ({
      id: JSON.stringify([subscription.url, group]), subscription, group, nested, label,
      name: group || (nested ? '未分组' : label), rows, primary: index === 0,
    }));
  });
  const bySource = new Map(groups.flatMap(group => group.rows.map(row => [row.key, group] as const)));
  const independent = sorted.filter(row => !bySource.has(row.key));
  const group = groups.find(row => row.id === groupFilter);
  const activeGroup = group?.id ?? (groupFilter === 'independent' ? 'independent' : 'all');
  const groupRows = group?.rows ?? (activeGroup === 'independent' ? independent : sorted);
  const activeCategory = category === 'all' || groupRows.some(row => kinds.get(row.key)?.has(category)) ? category : 'all';
  const visible = groupRows.filter(row => matches(row, bySource.get(row.key)?.name) &&
    (activeCategory === 'all' || kinds.get(row.key)?.has(activeCategory)));
  const showGroup = (id: string, kind: Kind = 'all') => {
    setGroupFilter(id);
    setCategory(kind);
    setGroupManagement(false);
    setProposed(new Set());
    setEditing('');
  };
  const selected = visible.filter(row => proposed.has(row.key));
  const removable = selected.filter(row => customKeys.has(row.key));
  const setBatch = (on: boolean) => {
    const current = useAppStore.getState();
    const chosen = new Set(selected.filter(row => !on || !row.isAdult || !current.yellowFilter || current.adultPageEnabled).map(row => row.key));
    current.setSelectedKeys(on ? [...new Set([...current.selectedKeys, ...chosen])] : current.selectedKeys.filter(key => !chosen.has(key)));
    if (chosen.size) toast(`${on ? '已启用' : '已停用'} ${chosen.size} 个源`, 'success');
  };

  const openClassification = (rows: SourceConfig[]) => {
    const keys = new Set(rows.map(row => row.key));
    const current = useAppStore.getState();
    const waiting = [...current.envSources, ...current.customAPIs].filter(row => keys.has(row.key) &&
      sourceVodTags(row, current.sourceChecks[row.key], manualVodTags(current.vodSourceTags, sourceIdentity(row.url))).has('unknown'));
    if (waiting.length) setClassificationKeys(open => open.length ? open : waiting.map(row => row.key));
  };

  const runChecks = async (targets: SourceConfig[]) => {
    const result = await checks.probe(targets, (source, report) => useAppStore.getState().recordSourceChecks({ [source.key]: report }));
    if (result) openClassification(targets);
    if (result && result.total > 1) toast(`测活完成 · ${result.passed}/${result.total} 个样本通过`, result.passed === result.total ? 'success' : 'info');
  };

  const importBusy = importer.loading || importer.review !== null || importer.updating;
  const showImport = () => {
    setGroupManagement(false);
    requestAnimationFrame(() => {
      importArea.current?.scrollIntoView({ block: 'nearest' });
      importArea.current?.focus({ preventScroll: true });
    });
  };

  const applyPending = () => {
    if (!pending) return;
    const current = useAppStore.getState();
    if (pending.kind === 'remove') {
      const count = current.removeCustomApis(pending.keys);
      setProposed(new Set());
      toast(`已移除 ${count} 个源`, 'success');
    } else if (pending.kind === 'unsubscribe') {
      current.removeSubscription(pending.url);
      toast('已移除分组', 'success');
    } else if (current.restorePreviousSubscriptionVod(pending.url)) {
      toast('已恢复上一次点播源列表', 'success');
    }
    setPending(null);
  };

  const renderRows = () => <ul className="space-y-2">
    {visible.map(source => {
      const owner = bySource.get(source.key);
      return <VodSourceRow key={source.key} source={source} selected={selectedKeys.has(source.key)}
        enabled={enabled(source)} groupDisabled={isInDisabledSubscription(store, source.key)}
        groupName={activeGroup === 'all' ? owner?.name : undefined}
        onGroup={() => { if (owner) showGroup(owner.id); }}
        editable={(!owner || owner.subscription.local === true) && customKeys.has(source.key)}
        blocked={!!source.isAdult && store.yellowFilter && !store.adultPageEnabled} showHealth={isSourceDisabled(store, source.key)}
        result={diagnostics(source)} kind={activeCategory} checking={checks.checking.has(source.key)} testing={!!checks.progress || importBusy}
        manualLabels={manualLabels(source)} onClassify={() => setClassificationKeys([source.key])}
        editing={editing === source.key} onEdit={() => setEditing(source.key)} onStopEdit={() => setEditing('')}
        picked={managing ? proposed.has(source.key) : undefined}
        onPick={() => setProposed(current => {
          const next = new Set(current);
          if (next.has(source.key)) next.delete(source.key); else next.add(source.key);
          return next;
        })}
        onTest={() => void runChecks([source])} />;
    })}
  </ul>;

  return <section className="space-y-3" onDragOver={event => {
    if (event.dataTransfer.types.includes('Files')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = importBusy ? 'none' : 'copy';
    }
  }} onDrop={event => {
    const file = event.dataTransfer.files[0];
    if (!file) return;
    event.preventDefault();
    if (importBusy) return;
    showImport();
    void importer.readFile(file);
  }}>
    <div hidden={groupManagement} className="space-y-4">
      {store.legacySourceRecoveryUnavailable && <p role="status" className="text-sm text-muted">未找到旧版源文件，可导入曾经保存的 JSON。</p>}
      <div ref={importArea} tabIndex={-1} aria-label="点播源导入" className="focus:outline-none">
        <VodSourceImport state={importer} onImported={openClassification} />
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-content">已安装 <span className="ml-1 font-normal text-muted tabular-nums">{all.length}</span></h3>
          {all.length > 0 && <div className="flex flex-wrap items-center gap-1.5">
            {!managing && !checks.progress && <button type="button" className="btn-ghost btn-sm min-h-8"
              disabled={importBusy} onClick={() => void runChecks(all)}>一键测活</button>}
            <button type="button" className="btn-ghost btn-sm min-h-8" aria-pressed={managing}
              onClick={() => { setManaging(value => !value); setProposed(new Set()); setEditing(''); }}>
              {managing ? '完成' : '批量管理'}
            </button>
          </div>}
        </div>
        <VodCheckProgress {...checks} />
        {(all.length > 0 || groups.length > 0) && <>
          <SearchInput value={query} onChange={value => { setQuery(value); setProposed(new Set()); }} placeholder="搜索已安装点播源" />
          <div className="flex flex-wrap items-center gap-1.5">
            <select aria-label="按分组筛选点播源" className="input min-h-8 min-w-24 flex-1 px-2 py-1"
              value={activeGroup} onChange={event => showGroup(event.target.value)}>
              <option value="all">全部分组</option>
              <option value="independent">独立源</option>
              {groups.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
            <Dropdown value={filter} options={FILTERS.map(({ id, name }) => ({ value: id, label: name }))} ariaLabel="源状态筛选"
              className="shrink-0" onChange={value => { setFilter(value as Filter); setProposed(new Set()); }} />
            {groups.length > 0 && <button type="button" className="btn-ghost btn-sm min-h-8"
              onClick={() => { setGroupManagement(true); setManaging(false); setProposed(new Set()); }}>管理分组</button>}
            <button type="button" className="btn-ghost btn-sm min-h-8" aria-haspopup="dialog" onClick={() => setBindingOpen(true)}>分类绑定</button>
          </div>
          <SourceCategoryTags label={group ? `${group.name} 的分类` : activeGroup === 'independent' ? '独立源的分类' : '全部点播源的分类'}
            rows={groupRows} kinds={kinds} options={options} active={activeCategory} onSelect={kind => {
              setCategory(activeCategory === kind ? 'all' : kind);
              setProposed(new Set());
            }} />
          <div className="flex flex-wrap items-center gap-1.5">
            {managing ? <>
              <button type="button" className="btn-ghost btn-sm" disabled={!visible.length}
                onClick={() => setProposed(selected.length === visible.length ? new Set() : new Set(visible.map(row => row.key)))}>
                {visible.length > 0 && selected.length === visible.length ? '取消全选' : '全选'}
              </button>
              {selected.length > 0 && <>
                <button type="button" className="btn-ghost btn-sm" disabled={!!checks.progress || importBusy} onClick={() => void runChecks(selected)}>测活</button>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setBatch(true)}>启用</button>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setBatch(false)}>停用</button>
                <button type="button" className="btn-ghost btn-sm text-danger" disabled={!removable.length}
                  onClick={() => setPending({ kind: 'remove', keys: removable.map(row => row.key) })}>移除</button>
                <span className="text-xs text-muted">已选 {selected.length}</span>
              </>}
            </> : <>
              {unknown.length > 0 && <button type="button" className="btn-ghost btn-sm" aria-haspopup="dialog"
                onClick={() => setClassificationKeys(unknown.map(row => row.key))}>待分类 {unknown.length}</button>}
              {filter === 'attention' && visible.some(row => isSourceDisabled(store, row.key)) && <button type="button" className="btn-ghost btn-sm" onClick={() => {
                for (const row of visible) if (isSourceDisabled(store, row.key)) store.clearSourceHealth(row.key);
              }}>恢复自动停用的源</button>}
              <span className="ml-auto text-xs text-muted tabular-nums">{visible.filter(enabled).length}/{visible.length} 启用</span>
            </>}
          </div>
        </>}
        {!all.length && !groups.length && <button type="button" className="btn-ghost btn-sm min-h-8" aria-haspopup="dialog"
          onClick={() => setBindingOpen(true)}>分类绑定</button>}
        {visible.length ? renderRows() : <EmptyState variant="plain" title={all.length ? '没有符合条件的源' : '还没有点播源'} />}
      </div>
    </div>

    {groupManagement && <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-content">管理分组</h3>
        <button type="button" className="btn-ghost btn-sm min-h-8" onClick={() => setGroupManagement(false)}>
          <Icon name="chevronLeft" className="size-4" /> 返回点播源
        </button>
      </div>
      <ul className="space-y-2">
        {groups.map(({ subscription, id, name, group: groupName, label, nested, rows, primary }) => {
          const locallyEnabled = nested ? !subscription.disabledVodGroups?.includes(groupName) : subscription.enabled !== false;
          return <li key={id} className="min-w-0 space-y-2 rounded-xl bg-card px-3.5 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-semibold text-content hover:text-accent"
                onClick={() => showGroup(id)} title={name}>
                <span className="truncate">{name}</span><Icon name="chevronRight" className="size-4 shrink-0 text-muted" />
              </button>
              <span className="text-xs text-muted tabular-nums whitespace-nowrap">{rows.filter(enabled).length}/{rows.length} 启用</span>
              <Switch label={`启用分组 ${name}`} checked={locallyEnabled} onChange={value => nested
                ? store.setVodGroupEnabled(subscription.url, groupName, value) : store.setSubscriptionEnabled(subscription.url, value)} />
            </div>
            <SourceCategoryTags label={`${name} 的分类`} rows={rows} kinds={kinds} options={options} active={null}
              onSelect={kind => showGroup(id, kind)} />
            {subscription.enabled === false && nested && <p className="text-xs text-muted">整个导入已停用</p>}
            {primary && <details className="text-xs text-muted">
              <summary className="cursor-pointer hover:text-content">导入管理</summary>
              <p className="mt-1.5 truncate" title={label}>{label}</p>
              {!subscription.local && <p className="mt-1 truncate" title={subscription.url}>{subscription.url}</p>}
              <div className="mt-2 flex flex-wrap gap-1.5">
                {!subscription.local && <button type="button" className="btn-ghost btn-sm" disabled={!!checks.progress || importBusy}
                  onClick={() => { showImport(); void importer.readSubscription(subscription.url); }}>检查更新</button>}
                {subscription.previousVod && <button type="button" className="btn-ghost btn-sm" onClick={() => setPending({ kind: 'rollback', url: subscription.url, name: label })}>恢复上次点播源</button>}
                {nested && subscription.enabled === false && <button type="button" className="btn-ghost btn-sm" onClick={() => store.setSubscriptionEnabled(subscription.url, true)}>启用整个导入</button>}
                <button type="button" className="btn-ghost btn-sm text-danger" onClick={() => setPending({ kind: 'unsubscribe', url: subscription.url, name: label })}>移除整个导入</button>
              </div>
              {subscription.lastStatus === 'error' && <p className="mt-2 text-warning">上次更新失败 · {subscription.lastError}</p>}
            </details>}
          </li>;
        })}
      </ul>
    </div>}

    {bindingOpen && <VodSourceBindingsDialog onClose={() => setBindingOpen(false)} />}
    {classificationSources.length > 0 && <VodSourceClassification sources={classificationSources} onClose={() => setClassificationKeys([])} />}
    <ConfirmDialog open={pending !== null} danger={pending?.kind !== 'rollback'} title={pending?.kind === 'unsubscribe' ? '移除整个导入？' : pending?.kind === 'rollback' ? '恢复上次点播源？' : '移除所选源？'}
      onConfirm={applyPending} onCancel={() => setPending(null)} confirmLabel={pending?.kind === 'rollback' ? '恢复' : '移除'}
      message={pending?.kind === 'remove' ? `将移除 ${pending.keys.length} 个源。已移除的订阅源可在下次更新时手动选回。`
        : pending?.kind === 'rollback' ? `恢复「${pending.name}」上次同步前的点播源列表。`
        : pending?.kind === 'unsubscribe' ? `将移除「${pending.name}」及其专属点播和直播源。共享直播源和频道收藏会保留。` : undefined} />
  </section>;
}

function SourceCategoryTags({ label, rows, kinds, options, active, onSelect }: {
  label: string;
  rows: SourceConfig[];
  kinds: ReadonlyMap<string, ReadonlySet<CategoryKind>>;
  options: { id: CategoryKind; name: string }[];
  active: Kind | null;
  onSelect: (kind: CategoryKind) => void;
}) {
  const tags = options.flatMap(({ id, name }) => {
    const count = rows.filter(row => kinds.get(row.key)?.has(id)).length;
    return count ? [{ id, name, count }] : [];
  });
  if (!tags.length) return null;
  return <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
    {tags.map(({ id, name, count }) => <button key={id} type="button" onClick={() => onSelect(id)} aria-pressed={active === id}
      aria-label={`${name}（${count} 个源）`}
      className={cn('chip max-w-full !px-2 !py-1', active === id ? 'bg-accent/10 text-accent font-medium' : 'text-muted bg-chip hover:text-content hover:bg-hover')}>
      <span className="min-w-0 truncate">{name}</span><span className="shrink-0 tabular-nums">{count}</span>
    </button>)}
  </div>;
}

function VodSourceRow({ source, selected, enabled, groupDisabled, groupName, onGroup, editable, blocked, showHealth,
  result, kind, checking, testing, editing, picked, manualLabels, onClassify, onPick, onEdit, onStopEdit, onTest }: {
  source: SourceConfig; selected: boolean; enabled: boolean; groupDisabled: boolean; groupName?: string; onGroup: () => void;
  editable: boolean; blocked: boolean; showHealth: boolean;
  result?: SourceCheckRecord; kind: Kind; checking: boolean; testing: boolean; editing: boolean; picked?: boolean;
  manualLabels: string[]; onClassify: () => void;
  onPick: () => void; onEdit: () => void; onStopEdit: () => void; onTest: () => void;
}) {
  const { toast } = useToast();
  const remove = () => {
    const snapshot = useAppStore.getState().removeCustomApi(source.key);
    if (snapshot) toast(`已移除「${source.name}」`, 'info', { action: { label: '撤销', onClick: () => {
      const ok = useAppStore.getState().restoreCustomApi(snapshot);
      toast(ok ? '已恢复' : '此源已重新添加', ok ? 'success' : 'warning');
    } } });
  };
  if (editing) return <li className="rounded-xl bg-card p-3.5"><SourceForm key={source.key} initial={source} onCancel={onStopEdit} onSubmit={patch => {
    const duplicate = [...useAppStore.getState().customAPIs, ...useAppStore.getState().envSources]
      .some(row => row.key !== source.key && sourceIdentity(row.url) === sourceIdentity(patch.url));
    if (duplicate) { toast('已存在相同地址的源', 'warning'); return; }
    useAppStore.getState().updateCustomApi(source.key, patch);
    onStopEdit();
  }} /></li>;
  return <li className={cn('min-w-0 rounded-xl bg-card px-3.5 py-3', picked && 'ring-1 ring-inset ring-accent/55')}>
    <div className="flex min-w-0 items-center gap-2.5">
      {picked !== undefined && <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={picked}
        onChange={onPick} aria-label={`选择 ${source.name}`} />}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-content" title={source.name}>{source.name}</p>
        <p className="mt-0.5 truncate text-xs text-muted" title={source.url}>{source.url}</p>
      </div>
      {picked === undefined && <Switch label={`启用 ${source.name}`} checked={selected} disabled={blocked && !selected}
        onChange={() => useAppStore.getState().toggleSourceSelected(source.key)} />}
    </div>

    <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted">
      {groupName && <button type="button" className="chip max-w-full bg-chip text-muted hover:text-content"
        title={groupName} aria-label={`查看分组 ${groupName}`} onClick={onGroup}><span className="truncate">{groupName}</span></button>}
      {isAnimeOnlySource(source) && <span>动漫专用</span>}
      {manualLabels.map(label => <span key={label} className="break-all text-accent">{label}</span>)}
      {source.preferred && <span className="text-accent">优先</span>}
      {enabled && <span className="text-accent">已启用</span>}
      {groupDisabled && <span>分组已停用</span>}
      {blocked && <span>内容过滤中</span>}
    </div>

    {picked === undefined && <>
      <div className="mt-2 rounded-md bg-chip px-2.5 py-1.5 text-xs text-muted">
        <VodCheckStatus result={result} checking={checking} showDate />
        {showHealth && <span className="ml-2"><HealthBadge sourceKey={source.key} /></span>}
      </div>
      {!!result?.categories?.length && <SourceCategories categories={source.isAdult
        ? result.categories.map(category => ({ ...category, kind: 'adult' })) : result.categories} kind={kind} />}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button type="button" className="btn-ghost btn-sm min-h-8" disabled={testing} onClick={onTest} aria-label={`测活 ${source.name}`}>
          <Icon name="bolt" className="size-4" /> 测活
        </button>
        <button type="button" className={cn('btn-ghost btn-sm min-h-8', source.preferred && 'text-accent bg-accent/10')}
          aria-label={`优先使用 ${source.name}`} aria-pressed={source.preferred === true}
          onClick={() => useAppStore.getState().setSourcePreferred(source.key, source.preferred !== true)}>{source.preferred ? '取消优先' : '设为优先'}</button>
        <button type="button" className="btn-ghost btn-sm min-h-8" onClick={onClassify} aria-label={`调整 ${source.name} 的分类`}>分类</button>
        {editable && <>
          <button type="button" className="btn-ghost btn-sm min-h-8" onClick={onEdit} aria-label={`编辑 ${source.name}`}>编辑</button>
          <button type="button" className="btn-ghost btn-sm min-h-8 ml-auto hover:text-danger" onClick={remove} aria-label={`移除 ${source.name}`}>移除</button>
        </>}
      </div>
    </>}
  </li>;
}

function SourceCategories({ categories, kind }: { categories: NonNullable<SourceCheckRecord['categories']>; kind: Kind }) {
  const base = [...BUILT_IN_VOD_TAGS, UNCATEGORIZED];
  const matching = base.filter(option => option.id === kind);
  const visible = matching.length ? categories.filter(category => (category.kind ?? 'unknown') === kind) : categories;
  if (!visible.length) return null;
  const groups = matching.length ? matching : base;
  return <details className="mt-1 text-xs text-muted">
    <summary className="cursor-pointer py-0.5">{new Set(visible.map(entry => entry.name)).size} 个原始类目</summary>
    <dl className="space-y-1 pt-1">
      {groups.map(group => {
        const entries = visible.filter(category => (category.kind ?? 'unknown') === group.id);
        return entries.length > 0 && <div key={group.id ?? 'other'} className="flex gap-2">
          <dt className="shrink-0 font-medium text-content">{group.name}</dt>
          <dd className="break-words">{entries.map(category => category.name).join('、')}</dd>
        </div>;
      })}
    </dl>
  </details>;
}
function SourceForm({
  initial,
  onCancel,
  onSubmit,
}: {
  initial: SourceConfig;
  onCancel: () => void;
  onSubmit: (data: { name: string; url: string; detail?: string; isAdult?: boolean; scope?: 'anime' }) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [detail, setDetail] = useState(initial?.detail ?? '');
  const [isAdult, setIsAdult] = useState(initial?.isAdult ?? false);
  const [animeOnly, setAnimeOnly] = useState(isAnimeOnlySource(initial));
  const { toast } = useToast();

  const submit = () => {
    const n = name.trim();
    const u = url.trim().replace(/\/+$/, '');
    if (!n || !u) {
      toast('请输入 API 名称和链接', 'warning');
      return;
    }
    if (!validateSourceUrl(u)) {
      toast('API 链接需以 http:// 或 https:// 开头', 'warning');
      return;
    }
    onSubmit({ name: n, url: u, detail: detail.trim() || undefined, isAdult, scope: animeOnly ? 'anime' : undefined });
  };

  return (
    <div className="space-y-2 border border-line rounded-lg p-3 bg-chip mb-2">
    <input
      className="input w-full"
      aria-label="点播源名称"
      placeholder="名称"
      value={name}
      onChange={(e) => setName(e.target.value)}
    />
    <input
      className="input w-full"
      aria-label="API 地址"
      placeholder="API 地址，如 https://example.com/api.php/provide/vod"
      value={url}
      onChange={(e) => setUrl(e.target.value)}
    />
    <input
      className="input w-full"
      aria-label="详情页地址（可选）"
      placeholder="详情页地址（可选），如 https://example.com"
      value={detail}
      onChange={(e) => setDetail(e.target.value)}
    />
      <ToggleRow label="仅用于动漫" description="开启后只参与动漫片子的搜索、播放换源和更新检查" checked={animeOnly} onChange={setAnimeOnly} />
      <label className="flex items-center gap-2 text-xs text-muted">
        <input
          type="checkbox"
          className="h-3.5 w-3.5 accent-pink-500"
          checked={isAdult}
          onChange={(e) => setIsAdult(e.target.checked)}
        />
        标记为成人内容源（受成人过滤控制）
      </label>
      <div className="flex gap-2 justify-end">
        <button className="btn-ghost btn-sm" onClick={onCancel}>
          取消
        </button>
        <button className="btn-primary btn-sm" onClick={submit}>
          保存
        </button>
      </div>
    </div>
  );
}
