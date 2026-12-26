'use client';

import { createContext, useContext } from 'react';

export type PlaybackPage = '/short-drama' | '/watch';

export const FollowingPlayback = createContext<{
  start: (page: PlaybackPage) => void;
  target: PlaybackPage | null;
  finish: () => void;
  discard: () => void;
}>({ start: () => {}, target: null, finish: () => {}, discard: () => {} });

export const useFollowingPlayback = () => useContext(FollowingPlayback);
