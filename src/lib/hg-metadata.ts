import type { HgVideo } from './hg-edge';
import { plainSynopsis } from './synopsis';
import type { HgTagGroup, HgVideoMetadata } from './types';

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const label = (value: unknown) => plainSynopsis(value)?.replace(/\s+/g, ' ').slice(0, 80);
const localDate = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai' });

function number(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim()))) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= Number.MAX_SAFE_INTEGER ? parsed : undefined;
}

export function hgPositiveInteger(value: unknown): number | undefined {
  const parsed = number(value);
  return parsed && Number.isSafeInteger(parsed) ? parsed : undefined;
}

function date(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.match(/^(\d{4}-\d{2}-\d{2})(?:$|[ T])/)?.[1] : undefined;
  if (text) {
    const timestamp = Date.parse(`${text}T00:00:00Z`);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(text) ? text : undefined;
  }
  const epoch = hgPositiveInteger(value);
  if (!epoch) return;
  const ms = epoch < 1e12 ? epoch * 1000 : epoch;
  if (ms >= 946684800000 && ms < 4102444800000) return localDate.format(ms);
}

function tags(entries: unknown[]): string[] {
  return [...new Set(entries.map(entry => label(typeof entry === 'string' ? entry : record(entry).name)))].filter((name): name is string => Boolean(name));
}

export function hgTagGroups(value: unknown): HgTagGroup[] {
  const raw = record(value).categories;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 40).flatMap(entry => {
    const row = record(entry);
    const name = label(row.name);
    const names = Array.isArray(row.tags) ? tags(row.tags.slice(0, 300)) : [];
    return name && names.length ? [{ name, tags: names }] : [];
  });
}

export function hgMetadata(item: HgVideo, availableEpisodes = hgPositiveInteger(item.episode_count)): HgVideoMetadata {
  const counts = record(item.counts);
  const stats = {
    popularity: number(counts.hot) ?? number(item.hot),
    plays: number(counts.play),
    likes: number(counts.like) ?? number(item.like_count),
    collections: number(counts.collect) ?? number(item.collect_count) ?? number(item.total_collect),
    comments: number(counts.comment) ?? number(item.comment_count),
  };
  const score = number(item.score);
  return {
    tags: tags([
      ...(Array.isArray(item.tag_links) ? item.tag_links.slice(0, 50) : []),
      ...(Array.isArray(item.tags) ? item.tags.slice(0, 50) : typeof item.tags === 'string' ? item.tags.slice(0, 4000).split(/[,，、]/) : []),
    ]),
    author: label(item.author?.name),
    score: score && score <= 10 ? score : undefined,
    createdDate: date(item.created_at),
    lastEpisodeDate: date(item.last_ep_at),
    durationSeconds: hgPositiveInteger(item.duration),
    availableEpisodes,
    original: item.is_original === true || item.is_original === 1 || undefined,
    hot: item.is_hot === true || item.is_hot === 1 || undefined,
    counts: Object.values(stats).some(value => value !== undefined) ? stats : undefined,
  };
}

export function hgActorNames(value: unknown): string | undefined {
  if (!Array.isArray(value)) return;
  const names = value.slice(0, 40).map(actor => label(typeof actor === 'string' ? actor : record(actor).name)).filter(Boolean);
  return [...new Set(names)].join(' / ') || undefined;
}

export function hgEpisodeRemarks(total: number | undefined, available: number | undefined, finished: boolean | undefined): string | undefined {
  if (finished === true) return (total ?? available) ? `共 ${total ?? available} 集` : '已完结';
  if (available) return `更新至 ${available} 集`;
  if (total) return `计划 ${total} 集`;
}
