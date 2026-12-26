'use client';
import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { desktopMediaEnabled } from './desktop-media';
import type { HongguoReservations } from './hongguo';

let current: HongguoReservations | undefined;
let requestId = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useShortDramaFollows() {
  return useSyncExternalStore(subscribe, () => current, () => undefined);
}

export function resetShortDramaFollows() {
  requestId++;
  current = undefined;
  listeners.forEach(listener => listener());
}

export async function refreshShortDramaFollows(force = false, seenId?: string) {
  if (!desktopMediaEnabled() || !window.libreTVDesktop?.shortDramaFollows) return undefined;
  const seq = ++requestId;
  try {
    const snapshot = await window.libreTVDesktop.shortDramaFollows(force, seenId);
    if (seq === requestId) {
      current = snapshot;
      listeners.forEach(listener => listener());
    }
    return snapshot;
  } catch (error) {
    if (seq === requestId) {
      current = { signedIn: false, error: '暂时无法读取红果预约' };
      listeners.forEach(listener => listener());
    }
    throw error;
  }
}

export const accountFavoritesKey = ['short-drama-account-favorites'] as const;
export const serialsKey = ['short-drama-serials'] as const;

export function useShortDramaSerials() {
  return useQuery({
    queryKey: serialsKey,
    queryFn: () => window.libreTVDesktop!.shortDramaSerials(),
    enabled: desktopMediaEnabled() && !!window.libreTVDesktop?.shortDramaSerials,
  });
}
