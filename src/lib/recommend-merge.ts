import { usesNativeCms } from './cms-service';
import { nativeMergeRecommendations } from './native-upstream';
import { mergeRecommendations, recommendationTitleKey, type RecommendItem } from './recommend-catalog';

export async function mergeServerRecommendations(items: RecommendItem[]): Promise<RecommendItem[]> {
  if (items.length > 1 && usesNativeCms()) {
    try {
      const response = await nativeMergeRecommendations(items.map(item => [recommendationTitleKey(item), item]));
      if (response.ok) return await response.json() as RecommendItem[];
      await response.body?.cancel();
    } catch { /* An unavailable local worker can be retried on the next request. */ }
  }
  return mergeRecommendations(items);
}
