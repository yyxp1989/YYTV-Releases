'use client';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { onShowFollowing, type FollowingRequest } from '@/lib/following-events';
import { FollowingPanel } from './following-panel';

export function GlobalFollowingPanel() {
  const pathname = usePathname();
  const [request, setRequest] = useState<FollowingRequest | null>(null);
  useEffect(() => onShowFollowing(setRequest), []);
  useEffect(() => setRequest(null), [pathname]);
  return request ? <FollowingPanel key={JSON.stringify(request)} initialCategory={request.category}
    initialId={request.id} friendDraft={request.draft} onClose={() => setRequest(null)} /> : null;
}
