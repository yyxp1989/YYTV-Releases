import { useInfiniteQuery } from '@tanstack/react-query';
import { friendsCall, friendsKey, type FriendHome, type FriendFinished, type FriendThread, type FriendView } from '@/lib/friends';

export type ActivityFilter = 'all' | 'received' | 'finished' | 'sent';
type Entry = FriendThread | FriendFinished;
type Stream = Exclude<FriendView, 'friends'>;

export function useStream(id: string, view: Stream, enabled: boolean, mine = false, circleId?: string) {
  return useInfiniteQuery({
    queryKey: [...friendsKey, id, 'feed', view, circleId, mine],
    queryFn: ({ pageParam }) => friendsCall('feed', { view, circleId, mine, before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: page => page.next ?? undefined,
    staleTime: 12_000,
    refetchInterval: 30_000,
    retry: false, enabled,
  });
}

export function useActivity(id: string, enabled: boolean, circleId?: string, showMine = false) {
  const received = useStream(id, 'received', enabled);
  const sent = useStream(id, 'sent', enabled);
  const circles = useStream(id, 'circles', enabled);
  const finished = useStream(id, 'finished', enabled);
  const own = useStream(id, 'finished', enabled && showMine, true);
  const group = useStream(id, 'circles', enabled && !!circleId, false, circleId);
  return { received, sent, circles, finished, own, group };
}

export type Activity = ReturnType<typeof useActivity>;
export const threadId = (row: Entry) => 'viewer' in row ? row.threadId : row.id;
export const actor = (row: Entry) => 'viewer' in row ? row.viewer : row.author;
export function activityRows(streams: Activity, home: FriendHome, me: string) {
  const entries = (stream: Activity['sent']) => stream.isError ? [] : stream.data?.pages.flatMap(page => page.items) ?? [];
  const rows = new Map<string, FriendThread>();
  const peers = new Map<string, string>();
  const labels = new Map<string, string | undefined>();
  for (const { person, alias, directScope } of home.friends) {
    if (directScope) peers.set(directScope,person.id);
    const name = alias || person.name;
    labels.set(name, labels.has(name) ? undefined : person.id);
  }
  for (const source of [streams.received, streams.sent, streams.circles, streams.group]) {
    for (const row of entries(source)) {
      if ('viewer' in row) continue;
      if (!row.circle && row.author.id !== me) peers.set(row.scopeId, row.author.id);
      rows.set(row.id, row);
    }
  }
  // Older servers omit the recipient ID on outgoing recommendations. Never guess between namesakes.
  function destination(row: Entry) {
    const thread = rows.get(threadId(row));
    if (row.circle) return row.scopeId ?? thread?.scopeId ?? (home.circles.filter(c => c.name === row.circle).length === 1
      ? home.circles.find(c => c.name === row.circle)?.id : undefined);
    if (row.scopeId === me) return undefined;
    if (row.scopeId && peers.has(row.scopeId)) return peers.get(row.scopeId);
    if (actor(row).id !== me) return actor(row).id;
    return (thread && peers.get(thread.scopeId)) || labels.get(row.scopeName);
  }
  const unread = new Set<string>();
  for (const row of rows.values()) {
    const key = destination(row);
    if (key && row.unread) unread.add(key);
  }
  return { entries, rows, destination, unread };
}
