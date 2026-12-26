'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { listManualWatches } from '@/lib/db';
import { indexManualWatches, type ManualWatch } from '@/lib/manual-watched';
import { Icon } from './icon';

const WatchedContext = createContext<{
  watches?: ManualWatch[];
  isWatched: ReturnType<typeof indexManualWatches>;
}>({ isWatched: () => false });

export function WatchedProvider({ children }: { children: ReactNode }) {
  const watches = useLiveQuery(listManualWatches, []);
  const value = useMemo(() => ({ watches, isWatched: indexManualWatches(watches ?? []) }), [watches]);
  return <WatchedContext.Provider value={value}>{children}</WatchedContext.Provider>;
}

export function useWatched() {
  return useContext(WatchedContext);
}

export function WatchedCheck({ bottom = false }: { bottom?: boolean }) {
  return <span className={bottom ? 'watched-check watched-check-bottom' : 'watched-check'} role="img" aria-label="已看完" title="已看完">
    <Icon name="check" aria-hidden className="h-5 w-5" />
  </span>;
}
