import Link from 'next/link';

export function AnimeDiscoveryLinks({ current }: { current?: 'ranking' | 'today' | 'schedule' }) {
  return <nav className="anime-discovery-links" aria-label="动漫发现">
    <Link href="/anime/ranking" aria-current={current === 'ranking' ? 'page' : undefined}>热度排行榜<span aria-hidden="true">↗</span></Link>
    <Link href="/anime/schedule?day=today" aria-current={current === 'today' ? 'page' : undefined}>今日更新<span aria-hidden="true">↗</span></Link>
    <Link href="/anime/schedule?day=all" aria-current={current === 'schedule' ? 'page' : undefined}>新番时间表<span aria-hidden="true">↗</span></Link>
  </nav>;
}
