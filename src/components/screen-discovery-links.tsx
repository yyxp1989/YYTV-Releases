import Link from 'next/link';
import { SCREEN_DISCOVERY_SECTIONS, screenDiscoveryUrl, type ScreenDiscoverySection, type ScreenKind } from '@/lib/screen-discovery';
import type { HotListId } from '@/lib/douban-weekly';

export function ScreenDiscoveryLinks({ kind, current, chart }: { kind: ScreenKind; current?: ScreenDiscoverySection; chart?: HotListId }) {
  return <nav className="anime-discovery-links screen-discovery-links" aria-label={`${kind === 'movie' ? '电影' : '剧集'}发现`}>
    {SCREEN_DISCOVERY_SECTIONS[kind].map(section => <Link key={section.id} href={screenDiscoveryUrl(kind, section.id, current === 'ranking' && section.id === current ? chart : undefined)} aria-current={current === section.id ? 'page' : undefined}>{section.title}<span aria-hidden="true">↗</span></Link>)}
  </nav>;
}
