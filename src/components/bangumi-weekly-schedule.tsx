'use client';

import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import type { RecommendItem } from '@/lib/recommend-catalog';
import { Icon } from './icon';

const WEEKDAYS = ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];

export function BangumiWeeklySchedule({ onPick }: { onPick: (title: string, item?: RecommendItem) => void }) {
  const headingId = useId();
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  const [today, setToday] = useState<number | null>(null);
  useEffect(() => {
    const update = () => setToday(new Date().getDay() || 7);
    update();
    const timer = setInterval(update, 60000);
    return () => clearInterval(timer);
  }, []);
  const query = useQuery({
    queryKey: ['bangumi-weekly-schedule'], queryFn: ({ signal }) => api.bangumiSchedule(signal),
    staleTime: 600000, gcTime: 3600000, refetchInterval: 600000, retry: 1,
  });
  const toggle = () => {
    // 折叠时预取可能已失败，展开时自动恢复，避免重复发起仍在进行的请求。
    if (!expanded && query.isError && !query.isFetching) void query.refetch({ cancelRefetch: false });
    setExpanded(!expanded);
  };
  const days = WEEKDAYS.map((label, index) => ({ label, weekday: index + 1, items: query.data?.days.find((day) => day.weekday === index + 1)?.items || [] }));
  const count = new Set(days.flatMap((day) => day.items.map((item) => item.id))).size;
  return <section className="bangumi-weekly" aria-labelledby={headingId}>
    <div className="bangumi-weekly-heading">
      <div><p className="section-kicker">本周放送</p><h2 id={headingId}><button type="button" className="bangumi-weekly-toggle" aria-expanded={expanded} aria-controls={contentId}
        onClick={toggle}>Bangumi 周更新<Icon name="chevronDown" className="w-5 h-5" /></button></h2></div>
      {query.data && <span className="bangumi-weekly-count">本周 {count} 部{today && <span>今天 · {WEEKDAYS[today - 1]}</span>}</span>}
    </div>
    <div id={contentId} hidden={!expanded}>
    {query.isError && !query.isFetching && <div className="bangumi-weekly-error" role="status">
      <p>{query.data ? '周更新暂未刷新，当前显示上次获取的片单。' : '周更新暂时无法加载，热门推荐仍可浏览。'}</p>
      <button type="button" onClick={() => void query.refetch()}><Icon name="refresh" className="w-4 h-4" />重试</button>
    </div>}
    {(query.data || query.isPending) && <>
      <p className="bangumi-weekly-scroll-hint">表内滚动查看完整片单，左右滑动查看其他星期</p>
      <div className="bangumi-weekly-scroll" role="region" aria-label="周一至周日放送表，可滚动查看" tabIndex={0} aria-busy={query.isPending}>
        <table className="bangumi-weekly-table">
          <caption className="sr-only">Bangumi 本周动漫放送安排，点击片名查看详情</caption>
          <thead><tr>{days.map((day) => <th scope="col" key={day.weekday} className={today === day.weekday ? 'is-today' : undefined}>
            {day.label}{today === day.weekday && <span>今天</span>}
          </th>)}</tr></thead>
          <tbody><tr>{days.map((day) => <td key={day.weekday} className={today === day.weekday ? 'is-today' : undefined}>
            {query.isPending ? <div className="bangumi-weekly-skeleton" aria-label={`${day.label}正在加载`}>{[0, 1, 2, 3].map((index) => <span className="animate-pulse" key={index} />)}</div>
              : day.items.length ? <ul>{day.items.map((item) => <li key={item.id}><button type="button" aria-haspopup="dialog" onClick={() => onPick(item.title, item)}>{item.title}</button></li>)}</ul>
                : <p className="bangumi-weekly-empty">暂无放送安排</p>}
          </td>)}</tr></tbody>
        </table>
      </div>
      <p className="bangumi-weekly-note">按 Bangumi 放送安排展示，片源上线时间可能不同</p>
    </>}
    </div>
  </section>;
}
