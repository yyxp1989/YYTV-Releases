import { Suspense } from 'react';
import { ScreenDiscoveryPage } from '@/components/screen-discovery-page';

export default function MovieDiscoveryPage() {
  return <Suspense><ScreenDiscoveryPage kind="movie" /></Suspense>;
}
