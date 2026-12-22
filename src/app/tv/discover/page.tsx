import { Suspense } from 'react';
import { ScreenDiscoveryPage } from '@/components/screen-discovery-page';

export default function TvDiscoveryPage() {
  return <Suspense><ScreenDiscoveryPage kind="tv" /></Suspense>;
}
