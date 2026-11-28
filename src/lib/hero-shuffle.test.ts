import { expect, it } from 'vitest';
import { drawHeroDeck, type HeroCandidate, type HeroDeck } from './hero-shuffle';

const pool = (size = 36): HeroCandidate[] => Array.from({ length: size }, (_, index) => ({ id: `film-${index}`, kind: (['movie', 'tv', 'anime'] as const)[index % 3] }));
const empty = (): HeroDeck => ({ ids: [], seen: [] });
const rng = () => { let seed = 17; return () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296); };

it('draws five distinct films covering all available categories instead of fixed leading entries', () => {
  const items = pool(), deck = drawHeroDeck(items, empty(), () => .8);
  expect(deck.ids).toHaveLength(5);
  expect(new Set(deck.ids).size).toBe(5);
  expect(new Set(deck.ids.map((id) => items.find((item) => item.id === id)!.kind)).size).toBe(3);
  expect(deck.ids).not.toEqual(items.slice(0, 5).map((item) => item.id));
});
it.each([0, 1, 2, 4, 5, 6, 11, 36])('handles %i available films and covers the entire pool before repeating', (size) => {
  const items = pool(size), random = rng(), history: string[] = [];
  let deck = empty();
  for (let round = 0; round < Math.ceil(size / 5) + 2; round++) {
    deck = drawHeroDeck(items, deck, random);
    expect(deck.ids).toHaveLength(Math.min(5, size));
    expect(new Set(deck.ids).size).toBe(deck.ids.length);
    history.push(...deck.ids);
  }
  expect(new Set(history.slice(0, size)).size).toBe(size);
});
it('continues the saved history across launches and avoids the preceding group at cycle boundaries', () => {
  const items = pool(10), random = rng();
  const first = drawHeroDeck(items, empty(), random), second = drawHeroDeck(items, JSON.parse(JSON.stringify(first)), random);
  const third = drawHeroDeck(items, second, random);
  expect(second.ids.every((id) => !first.ids.includes(id))).toBe(true);
  expect(third.ids.every((id) => !second.ids.includes(id))).toBe(true);
});
it('does not show the final film again immediately when the entire pool fits in one batch', () => {
  let deck = empty();
  const random = rng();
  for (let round = 0; round < 30; round++) {
    const next = drawHeroDeck(pool(3), deck, random);
    expect(next.ids[0]).not.toBe(deck.ids.at(-1)); deck = next;
  }
});
it('finishes the priority pool in separate batches before showing regular candidates and reshuffling', () => {
  const items = pool(12).map((item, index) => ({ ...item, kind: 'movie', priority: index < 6 }));
  const random = rng();
  const first = drawHeroDeck(items, empty(), random);
  const second = drawHeroDeck(items, JSON.parse(JSON.stringify(first)), random);
  const third = drawHeroDeck(items, second, random);
  const fourth = drawHeroDeck(items, third, random);
  const fifth = drawHeroDeck(items, fourth, random);
  expect([first, second, third, fourth, fifth].map(deck => deck.ids.length)).toEqual([5, 1, 5, 1, 5]);
  expect(new Set([...first.ids, ...second.ids])).toEqual(new Set(items.slice(0, 6).map(item => item.id)));
  expect(new Set([...third.ids, ...fourth.ids])).toEqual(new Set(items.slice(6).map(item => item.id)));
  expect(fifth.ids.every(id => items.find(item => item.id === id)?.priority)).toBe(true);
});
it('takes new hot entries while dropping removed IDs from both the batch and stored history', () => {
  const deck = drawHeroDeck([{ id: 'new-hot', kind: 'movie' }, { id: 'still-hot', kind: 'tv' }], { ids: ['removed', 'still-hot'], seen: ['removed', 'still-hot'] }, () => 0);
  expect(deck.ids[0]).toBe('new-hot');
  expect(deck.ids).not.toContain('removed'); expect(deck.seen).not.toContain('removed');
});
it('deduplicates identities and leaves caller-owned inputs and persisted state untouched', () => {
  const items = pool(6); items.push({ ...items[0] });
  const previous = { ids: ['film-0'], seen: ['film-0'] }, saved = JSON.stringify({ items, previous });
  const deck = drawHeroDeck(items, previous, rng());
  expect(new Set(deck.ids).size).toBe(5); expect(JSON.stringify({ items, previous })).toBe(saved);
});
it.each(['movie', 'tv', 'anime', 'web', 'publication'])('rotates successive groups for a single %s pool before repeating', kind => {
  const items = Array.from({ length: 15 }, (_, index) => ({ id: `${kind}-${index}`, kind })), random = rng();
  let deck = empty(); const visited: string[] = [];
  for (let group = 0; group < 3; group++) {
    const previous = deck; deck = drawHeroDeck(items, previous, random);
    expect(deck.ids).toHaveLength(5);
    expect(deck.ids.every(id => !previous.ids.includes(id))).toBe(true);
    visited.push(...deck.ids);
  }
  expect(new Set(visited).size).toBe(items.length);
});
