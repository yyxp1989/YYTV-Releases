export interface HeroCandidate { id: string; kind: string; priority?: boolean }
export interface HeroDeck { ids: string[]; seen: string[] }

/** Draw across categories without repeating until the current hot pool is exhausted. */
export function drawHeroDeck(pool: HeroCandidate[], previous: HeroDeck, random = Math.random, size = 5): HeroDeck {
  const unique = [...new Map(pool.map((item) => [item.id, item])).values()];
  const valid = new Set(unique.map((item) => item.id));
  let seen = new Set(previous.seen.filter((id) => valid.has(id)));
  let candidates = unique;
  if (unique.some((item) => item.priority)) {
    if (seen.size === unique.length) seen.clear();
    const remaining = unique.filter((item) => !seen.has(item.id));
    const preferred = remaining.filter((item) => item.priority);
    // Finish the priority group even if fewer than five items remain.
    candidates = preferred.length ? preferred : remaining;
  }
  const ids: string[] = [], counts = new Map<string, number>();
  const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)];
  while (ids.length < Math.min(size, candidates.length)) {
    let available = candidates.filter((item) => !seen.has(item.id));
    if (!available.length) {
      seen = new Set(ids);
      available = candidates.filter((item) => !seen.has(item.id));
    }
    // Avoid returning to the immediately preceding batch when a new cycle starts.
    const fresh = available.filter((item) => !previous.ids.includes(item.id));
    if (fresh.length) available = fresh;
    if (!ids.length && available.length > 1) available = available.filter((item) => item.id !== previous.ids.at(-1));
    const kinds = [...new Set(available.map((item) => item.kind))];
    const minimum = Math.min(...kinds.map((kind) => counts.get(kind) || 0));
    const kind = pick(kinds.filter((kind) => (counts.get(kind) || 0) === minimum));
    const item = pick(available.filter((candidate) => candidate.kind === kind));
    ids.push(item.id); seen.add(item.id); counts.set(kind, (counts.get(kind) || 0) + 1);
  }
  return { ids, seen: [...seen] };
}
