import { useCallback, useEffect, useRef } from 'react';
import { canUseFriends, friendsCall } from '@/lib/friends';

export function usePlaybackPresence(title: string) {
  const last = useRef(0);
  const pending = useRef(Promise.resolve());
  const post = useCallback((value: string) => {
    pending.current = pending.current.then(async () => { await friendsCall('presence', { title:value }); }).catch(() => {});
  }, []);
  useEffect(() => () => {
    if (last.current) post('');
    last.current = 0;
  }, [title, post]);
  return useCallback(() => {
    if (!title || !canUseFriends() || Date.now()-last.current < 40000) return;
    last.current = Date.now();
    post(title);
  }, [title,post]);
}
