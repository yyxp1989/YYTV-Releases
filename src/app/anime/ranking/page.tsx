import { Suspense } from 'react';
import { AnimeDiscoveryPage } from '@/components/anime-discovery-page';

export default function AnimeRankingPage() {
  return <Suspense><AnimeDiscoveryPage view="ranking" /></Suspense>;
}
