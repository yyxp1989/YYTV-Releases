import { Suspense } from 'react';
import { AnimeDiscoveryPage } from '@/components/anime-discovery-page';

export default function AnimeSchedulePage() {
  return <Suspense><AnimeDiscoveryPage view="schedule" /></Suspense>;
}
