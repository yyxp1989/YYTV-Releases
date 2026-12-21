import { db } from './db';
import { achievementTags, finishedWorkKey, type AchievementAward, type AchievementProgress, type FinishedWork } from './achievements';
import { friendWork } from './friends';
import type { HongguoCard } from './hongguo';

export type RecordedWork = FinishedWork & { key: string; manualOnly?: boolean; total?: number };

export function shortAchievementWork(card: HongguoCard): FinishedWork & { total: number } {
  return { kind: 'short', title: card.title, total: card.total, seriesId: card.seriesId, cover: card.cover, tags: card.tags };
}

export async function recordAchievementWork(work: FinishedWork, origin: 'manual' | 'playback' = 'playback') {
  const key = finishedWorkKey(work);
  await db.transaction('rw', db.achievementWorks, async () => {
    const previous = await db.achievementWorks.get(key);
    const evidence = Object.fromEntries(Object.entries(work).filter(([, value]) => value != null));
    const tags = [...new Set([...(previous?.tags || []), ...(work.tags || [])])];
    const manualOnly = origin === 'manual' && (!previous || previous.manualOnly === true);
    const row = { ...previous, ...evidence, key, tags, manualOnly } as RecordedWork;
    if (JSON.stringify(previous) !== JSON.stringify(row)) await db.achievementWorks.put(row);
  });
}

export async function readAchievementWorks(): Promise<FinishedWork[]> {
  const [recorded, meta] = await Promise.all([
    db.achievementWorks.toArray(), db.syncMeta.get('state'),
  ]);
  const manual = (meta?.manualWatched ?? []).flatMap(mark => {
    const work = friendWork(mark);
    return work ? [{ ...work, tags: achievementTags(mark.reference?.typeName) }] : [];
  });
  return [...recorded, ...manual];
}

export async function unlockAchievements(progress: AchievementProgress[]) {
  const candidates = progress.filter(item => item.count >= item.badge.target);
  if (!candidates.length) return [];
  return db.transaction('rw', db.achievementAwards, async () => {
    const existing = new Set(await db.achievementAwards.toCollection().primaryKeys());
    const at = Date.now();
    const added: AchievementAward[] = candidates.filter(entry => !existing.has(entry.badge.id))
      .map(({ badge }) => ({ id: badge.id, at }));
    if (added.length) await db.achievementAwards.bulkAdd(added);
    return added;
  });
}
