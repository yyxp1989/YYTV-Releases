'use client';

import { useState } from 'react';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import { adultSourceCoverStorage } from '@/lib/adult-cover-source-index';
import { adultLibrary } from '@/lib/adult-library';
import type { ProfessionalRankBoard } from '@/lib/adult-professional-rankings';
import { api } from '@/lib/client-api';
import { indexedJavDbAnimeEntries } from '@/lib/javdb-anime-index';
import type { SourceConfig } from '@/lib/types';
import { formatCacheBytes } from '@/lib/video-cache-groups';

const sections = [{ section: 'movie', label: '影片' }, { section: 'anime', label: '动漫' }] as const;
const storageLabel = (count: number, bytes: number) => `${count} 张 · ${formatCacheBytes(bytes)}`;

export function AdultSourceCoverStorage({ sources, section: selected }: {
  sources: Record<AdultMediaSection, SourceConfig[]>;
  section: AdultMediaSection;
}) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<{ section: AdultMediaSection; key: string }>();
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
      if (section === 'anime') {
        const indexed = await Promise.all([indexedJavDbAnimeEntries('app'), indexedJavDbAnimeEntries('web')]);
        rankCovers.push(...indexed.flat().flatMap(entry => [entry.thumb, entry.cover]));
      }
      return adultSourceCoverStorage(section, sources[section], files, signal, rankCovers);
    },
    staleTime: 10_000,
    retry: false,
  })) });
  const clear = useMutation({
    mutationFn: async ({ section, ids }: { section: AdultMediaSection; ids: string[] }) => {
      for (let start = 0; start < ids.length; start += 1000) {
        await api.clearAdultCoverStorage(section, ids.slice(start, start + 1000));
      }
    },
    onSuccess: () => setConfirm(undefined),
    onSettled: (_, __, { section }) => client.invalidateQueries({ queryKey: ['adult-source-cover-storage', section] }),
  });

  return <section aria-label="源封面缓存" className="adult-source-cover-storage">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3>源封面缓存</h3>
      <button type="button" className="btn-ghost btn-sm" disabled={clear.isPending || storage.some(result => result.isFetching)}
        onClick={() => { for (const result of storage) void result.refetch(); }}>刷新</button>
    </div>
    {sections.map(({ section, label }, index) => {
      const { data, isError, isFetching } = storage[index];
      const rows = data ? [...data.sources,
        ...(data.ranking.count ? [{ ...data.ranking, key: 'ranking', name: '榜单' }] : []),
        ...(data.unassigned.count ? [{ ...data.unassigned, key: 'unassigned', name: '未归属' }] : []),
      ] : [];
      return <details key={section} open={section === selected}>
        <summary><strong>{label}</strong><span className="tabular-nums">
          {data ? storageLabel(data.count, data.bytes) : isError ? '暂时无法统计' : '正在统计…'}
        </span></summary>
        {data && <>
          {rows.length ? <ul aria-label={label + '各源封面缓存'}>
            {rows.map(row => {
              const confirming = confirm?.section === section && confirm.key === row.key;
              return <li key={row.key} className="flex-wrap items-center">
                <span className="min-w-0 flex-1 break-all">{row.name}</span>
                <span className="shrink-0 tabular-nums text-muted">{storageLabel(row.count, row.bytes)}</span>
                {confirming ? <div className="flex w-full flex-wrap items-center justify-end gap-2">
                  <p className="mr-auto">清空这一来源的 {row.clearable.length} 张独占封面？</p>
                  <button type="button" className="btn-ghost btn-sm" disabled={clear.isPending} onClick={() => setConfirm(undefined)}>取消</button>
                  <button type="button" className="btn-ghost btn-sm adult-clear-button" disabled={clear.isPending || isFetching || !row.clearable.length}
                    aria-label={'确认清空' + row.name + '封面缓存'}
                    onClick={() => clear.mutate({ section, ids: row.clearable })}>{clear.isPending ? '正在清空…' : '确认清空'}</button>
                  {clear.isError && <p role="alert" className="w-full">封面缓存未能全部清空，请刷新后重试。</p>}
                </div> : <button type="button" className="btn-ghost btn-sm shrink-0 adult-clear-button"
                  aria-label={'清空' + row.name + '封面缓存'}
                  disabled={clear.isPending || isFetching || !row.clearable.length}
                  onClick={() => { clear.reset(); setConfirm({ section, key: row.key }); }}>清空</button>}
              </li>;
            })}
          </ul> : <p className="px-3 pb-2">暂无源封面缓存</p>}
          {!!data.shared && <p className="px-3 pb-2">共用封面计入各源，清空时保留，合计按文件去重。</p>}
          {isError && !isFetching && <p className="px-3 pb-2" role="status">刷新失败，显示上次统计。</p>}
        </>}
      </details>;
    })}
  </section>;
}
