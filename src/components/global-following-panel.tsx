'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { onShowFollowing, type FollowingRequest } from '@/lib/following-events';
import { FollowingPlayback, type PlaybackPage } from './following-playback';
import { FollowingPanel } from './following-panel';

export function GlobalFollowingPanel({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const previous = useRef(pathname);
  const [request, setRequest] = useState<FollowingRequest | null>(null);
  const [playback, setPlayback] = useState<{ from: string; target: PlaybackPage } | null>(null);
  const close = () => { setRequest(null); setPlayback(null); };
  useEffect(() => onShowFollowing(next => {
    setPlayback(null);
    setRequest(next);
  }), []);

  // Keep the original panel mounted for this trip only, including browser Back.
  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    if (pathname === playback?.target) return;
    if (pathname === playback?.from) setPlayback(null);
    else close();
  }, [pathname, playback]);

  const start = (target: PlaybackPage) => {
    if (request) setPlayback({ from: pathname, target });
  };
  const finish = () => {
    if (!playback) return;
    if (playback.from !== pathname || pathname === '/watch') router.back();
    if (playback.from === pathname) setPlayback(null);
  };
  return <FollowingPlayback.Provider value={{ start, target: playback?.target ?? null, finish, discard: close }}>
    {request && <FollowingPanel key={JSON.stringify(request)} initialCategory={request.category}
      initialId={request.id} friendDraft={request.draft} onClose={close} />}
    {children}
  </FollowingPlayback.Provider>;
}
