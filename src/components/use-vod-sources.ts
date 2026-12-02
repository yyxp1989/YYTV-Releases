'use client';

import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { selectedVodSources, useAppStore } from '@/lib/store';

export function useVodSources(includeCooling = false) {
  const selection = useAppStore(useShallow(state => ({
    customAPIs: state.customAPIs, envSources: state.envSources, selectedKeys: state.selectedKeys,
    subscriptions: state.subscriptions, sourceHealth: includeCooling ? undefined : state.sourceHealth,
    sourcePreferences: state.sourcePreferences, sourceChecks: state.sourceChecks,
    vodSourceTags: state.vodSourceTags, vodSourceBindings: state.vodSourceBindings, yellowFilter: state.yellowFilter, adultPageEnabled: state.adultPageEnabled,
  })));
  return useMemo(() => selectedVodSources(selection), [selection]);
}
