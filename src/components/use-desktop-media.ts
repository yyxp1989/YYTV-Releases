'use client';

import { useSyncExternalStore } from 'react';
import { desktopMediaEnabled } from '@/lib/desktop-media';

const subscribe = () => () => {};
const serverSnapshot = () => false;

/** Hide native-only controls during SSR, then reveal them only in the desktop shell. */
export function useDesktopMedia(): boolean {
  return useSyncExternalStore(subscribe, desktopMediaEnabled, serverSnapshot);
}
