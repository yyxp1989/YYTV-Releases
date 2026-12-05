'use client';

import { useState } from 'react';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import { adultSourceCoverStorage } from '@/lib/adult-cover-source-index';
import { adultLibrary } from '@/lib/adult-library';
import type { ProfessionalRankBoard } from '@/lib/adult-professional-rankings';
import { api } from '@/lib/client-api';
import type { SourceConfig } from '@/lib/types';
import { formatCacheBytes } from '@/lib/video-cache-groups';

const sections = [{ section: 'movie', label: '影片' }, { section: 'anime', label: '动漫' }] as const;
const storageLabel = (count: number, bytes: number) => `${count} 张 · ${formatCacheBytes(bytes)}`;

export function AdultSourceCoverStorage({ sources, section: selected }: {
  sources: Record<AdultMediaSection, SourceConfig[]>;
  section: AdultMediaSection;
}) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<AdultMediaSection>();
  const storage = useQueries({ queries: sections.map(({ section }) => ({
    queryKey: ['adult-source-cover-storage', section, sources[section]],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const files = await api.adultCoverInventory(section, signal);
      if (!files.length) return adultSourceCoverStorage(section, sources[section], files, signal);
      const saved = await adultLibrary.metadata.where('id').startsWith(`[${JSON.stringify(section)},"javdb:rank",`)
        .toArray().catch(() => []);
      const cached = client.getQueriesData<ProfessionalRankBoard | { pages: ProfessionalRankBoard[] }>({ queryKey: ['adult-professional-board'] })
        .flatMap(([key, board]) => key[2] !== section || !board ? [] : 'pages' in board ? board.pages : [board]);
      const rankCovers = [...saved.flatMap(row => row.state === 'bound' && row.rankOnly ? [row.match.cover] : []),
        ...cached.flatMap(board => board.entries.map(entry => entry.cover))];
      return adultSourceCoverStorage(section, sources[section], files, signal, rankCovers);
    },
    staleTime: 10_000,
    retry: false,
  })) });
  const clear = useMutation({
    mutationFn: async (section: AdultMediaSection) => {
      await api.clearAdultCoverStorage(section);
      await client.invalidateQueries({ queryKey: ['adult-source-cover-storage', section] });
    },
    onSuccess: () => setConfirm(undefined),
  });

  return <section aria-label="源封面缓存" className="adult-source-cover-storage">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3>源封面缓存</h3>
      <button type="button" className="btn-ghost btn-sm" disabled={storage.some(result => result.isFetching)}
        onClick={() => { for (const result of storage) void result.refetch(); }}>刷新</button>
    </div>
    {sections.map(({ section, label }, index) => {
      const { data, isError, isFetching } = storage[index];
      return <details key={section} open={section === selected}>
        <summary><strong>{label}</strong><span className="tabular-nums">
          {data ? storageLabel(data.count, data.bytes) : isError ? '暂时无法统计' : '正在统计…'}
        </span></summary>
        {data && <>
          {data.sources.length || data.ranking.count || data.unassigned.count ? <ul aria-label={`${label}各源封面缓存`}>
            {data.sources.map(row => <li key={row.key}><span>{row.name}</span>
              <span className="tabular-nums">{storageLabel(row.count, row.bytes)}</span></li>)}
            {!!data.ranking.count && <li><span>榜单</span>
              <span className="tabular-nums">{storageLabel(data.ranking.count, data.ranking.bytes)}</span></li>}
            {!!data.unassigned.count && <li><span>未归属</span>
              <span className="tabular-nums">{storageLabel(data.unassigned.count, data.unassigned.bytes)}</span></li>}
          </ul> : <p className="px-3 pb-2">暂无源封面缓存</p>}
          {!!data.shared && <p className="px-3 pb-2">共用封面计入各源，合计按文件去重。</p>}
          {isError && !isFetching && <p className="px-3 pb-2" role="status">刷新失败，显示上次统计。</p>}
          {(confirm === section || !!data.count) && <div className="flex flex-wrap items-center justify-end gap-2 px-3 pb-2">
            {confirm === section ? <>
              <p className="mr-auto">清空{label}源封面缓存？片库资料和封面匹配索引会保留。</p>
              <button type="button" className="btn-ghost btn-sm" disabled={clear.isPending} onClick={() => setConfirm(undefined)}>取消</button>
              <button type="button" className="btn-ghost btn-sm adult-clear-button" disabled={clear.isPending}
                onClick={() => clear.mutate(section)}>{clear.isPending ? '正在清空…' : `确认清空${label}源封面`}</button>
              {clear.isError && <p role="alert" className="w-full">暂时无法清空源封面缓存，请重试。</p>}
            </> : <button type="button" className="btn-ghost btn-sm" disabled={clear.isPending || isFetching}
              onClick={() => { clear.reset(); setConfirm(section); }}>{`清空${label}源封面缓存`}</button>}
          </div>}
        </>}
      </details>;
    })}
  </section>;
}
