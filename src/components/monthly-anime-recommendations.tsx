'use client';

import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import type { RecommendItem } from '@/lib/recommend-catalog';
import { localCalendarDate, premiereStatus } from '@/lib/premiere-calendar';
import { DoubanCard } from './video-card';
import { useAutoRecommendRatings } from './use-auto-recommend-ratings';
import { Icon } from './icon';

const RANGES = [{ value: 'all', label: '全部' }, { value: 'started', label: '已开播' }, { value: 'upcoming', label: '待开播' }] as const;

export function MonthlyAnimeRecommendations({ onPick }: { onPick: (title: string, item?: RecommendItem) => void }) {
  const id = useId();
  const [date, setDate] = useState('');
  const [range, setRange] = useState<(typeof RANGES)[number]['value']>('all');
  useEffect(() => {
    const update = () => setDate(localCalendarDate()); update();
    const timer = setInterval(update, 60000);
    return () => clearInterval(timer);
  }, []);
  const query = useQuery({
    queryKey: ['monthly-anime', date], queryFn: ({ signal }) => api.monthlyAnime(date, signal),
    enabled: !!date, staleTime: 1800000, gcTime: 3600000, refetchInterval: 1800000, retry: 1,
  });
  const items = query.data?.date === date ? query.data.items.filter((item) => premiereStatus(item, date)) : [];
  const counts = { all: items.length, started: items.filter((item) => premiereStatus(item, date) === 'started').length, upcoming: items.filter((item) => premiereStatus(item, date) === 'upcoming').length };
  const ratings = useAutoRecommendRatings(items.filter((item) => range === 'all' || premiereStatus(item, date) === range), !!date);
  const monthLabel = date ? `${date.slice(0, 4)}年${Number(date.slice(5, 7))}月` : '本月';
  return <section className="monthly-anime" aria-labelledby={id}>
    <div className="monthly-anime-heading">
      <div><p className="section-kicker">{monthLabel} · 新番首播</p><h2 id={id}>本月新番推荐</h2></div>
      <div className="monthly-anime-filters" role="group" aria-label="本月新番范围">
        {RANGES.map((option) => <button key={option.value} type="button" aria-pressed={range === option.value} onClick={() => setRange(option.value)}>{option.label}{query.data && <span>{counts[option.value]}</span>}</button>)}
      </div>
    </div>
    {(query.isError || !!query.data?.warnings.length) && <div className="monthly-anime-warning" role="status"><p>{query.data ? '部分新番暂未获取，已显示可获取的推荐。' : '本月新番暂时无法加载，其他推荐仍可浏览。'}</p><button className="btn-ghost" type="button" disabled={query.isFetching} onClick={() => void query.refetch()}><Icon name="refresh" className="w-4 h-4" />{query.isFetching ? '正在重试…' : '重试'}</button></div>}
    {query.isPending ? <div className="monthly-anime-skeleton" aria-label="正在加载本月新番">{[0, 1, 2, 3, 4, 5].map((index) => <div className="animate-pulse" key={index} />)}</div>
      : ratings.items.length ? <div className="media-rail" role="region" aria-label="本月新番片单" tabIndex={0} onKeyDown={(event) => {
        if (event.target !== event.currentTarget || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault(); event.currentTarget.scrollBy({ left: (event.key === 'ArrowLeft' ? -1 : 1) * event.currentTarget.clientWidth * .8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }}>{ratings.items.map((item) => <div className="monthly-anime-tile" key={item.id}>
        <DoubanCard item={{ ...item, providerLabels: [item.bangumiId ? 'Bangumi' : '豆瓣', item.format || ''].filter(Boolean) }} onClick={() => onPick(item.title, item)} />
        <p className="monthly-anime-airdate"><span className={premiereStatus(item, date) === 'upcoming' ? 'is-upcoming' : undefined}>{premiereStatus(item, date) === 'upcoming' ? '待开播' : item.date === date ? '今日开播' : '已开播'}</span><time dateTime={item.date}>{Number(item.date!.slice(5, 7))}月{Number(item.date!.slice(8, 10))}日首播</time></p>
      </div>)}</div>
        : !query.isError && <p className="monthly-anime-empty">{range === 'upcoming' ? '本月暂未收录更多待开播新番。' : range === 'started' ? '本月暂未收录已开播新番。' : '本月暂未收录首播新番。'}</p>}
    <p className="monthly-anime-note">按首播日期与 Bangumi 热度推荐，片源上线时间可能不同</p>
  </section>;
}
