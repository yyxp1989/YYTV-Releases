'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AutoRecommendationRatings, type RatingProgress } from '@/lib/auto-recommend-ratings';
import { api } from '@/lib/client-api';
import { recommendationRatingKey, type RecommendItem } from '@/lib/recommend-catalog';

const loader = new AutoRecommendationRatings((items, cacheOnly, signal) => api.recommendationRatings(items, true, signal, cacheOnly));
const serverSnapshot = () => 0;

export function useAutoRecommendRatings(items: RecommendItem[], enabled: boolean) {
  useSyncExternalStore(loader.subscribe, loader.snapshot, serverSnapshot);
  const [progress, setProgress] = useState<RatingProgress>({ loading: false, retrying: false });
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const identity = items.map(recommendationRatingKey).join('\n');
  useEffect(() => {
    if (!enabled || !itemsRef.current.length) { setProgress({ loading: false, retrying: false }); return; }
    const controller = new AbortController();
    void loader.load(itemsRef.current, {
      signal: controller.signal, progress: setProgress,
      priority: () => new Set(Array.from(document.querySelectorAll<HTMLElement>('[data-rating-key]')).filter((element) => {
        const rect = element.getBoundingClientRect(); return rect.bottom >= 0 && rect.top <= innerHeight + 400 && rect.right >= 0 && rect.left <= innerWidth + 400;
      }).map((element) => element.dataset.ratingKey!)),
    });
    return () => controller.abort();
  }, [identity, enabled]);
  return {
    ...progress,
    items: items.map((item) => {
      const patch = loader.get(item);
      return { ...item,
        ...(patch?.doubanId ? { doubanId: patch.doubanId } : {}),
        ...(patch?.doubanRating !== undefined ? { doubanRating: patch.doubanRating } : {}),
        ...(patch?.imdbId ? { imdbId: patch.imdbId } : {}),
        imdbRating: patch?.imdbState === 'unavailable' ? undefined : patch?.imdbRating ?? item.imdbRating,
        imdbVotes: patch?.imdbState === 'unavailable' ? undefined : patch?.imdbVotes ?? item.imdbVotes,
        ratingKey: recommendationRatingKey(item), imdbState: patch?.imdbState,
      };
    }),
  };
}
