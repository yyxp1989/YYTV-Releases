'use client';

import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { VodSourceBindings } from '@/lib/vod-source-tags';
import { selectedVodSources, useAppStore } from '@/lib/store';
import { useAdultPageEnabled } from './auth';

export function useVodSources(includeCooling = false, bindings?: VodSourceBindings) {
  const adultPageEnabled = useAdultPageEnabled();
  const selection = useAppStore(useShallow(state => ({
    customAPIs: state.customAPIs, envSources: state.envSources, selectedKeys: state.selectedKeys,
    subscriptions: state.subscriptions, sourceHealth: includeCooling ? undefined : state.sourceHealth,
    sourcePreferences: state.sourcePreferences, sourceChecks: state.sourceChecks,
    vodSourceTags: state.vodSourceTags, vodSourceBindings: bindings ?? state.vodSourceBindings, adultPageEnabled,
  })));
  return useMemo(() => selectedVodSources(selection), [selection]);
}
