import type { HgSourceMeta } from './hg-source';
import type { SourceConfig } from './types';

const HG_REFERENCE = '/api/hg/playback';

export function hgEpisodeReference(source: Pick<SourceConfig, 'url'>, meta: Pick<HgSourceMeta, 'origin'>, id: string, ep: number): string {
  const token = Buffer.from(JSON.stringify({ u: source.url, o: meta.origin }), 'utf8').toString('base64url');
  return `${HG_REFERENCE}?src=${token}&id=${encodeURIComponent(id)}&ep=${Number(ep) || 1}`;
}

export function isHgEpisodeReference(value: string): boolean {
  return typeof value === 'string' && value.startsWith(`${HG_REFERENCE}?`);
}

export function parseHgReference(value: string): { url: string; origin: string; id: string; ep: number } | null {
  if (!isHgEpisodeReference(value)) return null;
  const query = new URL(value, 'https://local.invalid').searchParams;
  const raw = query.get('src') || '';
  const id = query.get('id') || '';
  const ep = Number(query.get('ep')) || 1;
  if (!raw || !/^\d{1,30}$/.test(id)) return null;
  try {
    const payload = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!payload || typeof payload.u !== 'string' || !/^https?:\/\//i.test(payload.u)) return null;
    if (typeof payload.o !== 'string' || !/^https:\/\//i.test(payload.o)) return null;
    return { url: payload.u, origin: new URL(payload.o).origin, id, ep };
  } catch {
    return null;
  }
}
