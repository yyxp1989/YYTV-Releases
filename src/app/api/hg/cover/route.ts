import { guardRequest } from '@/lib/api-guard';
import { HG_COVER_PATH } from '@/lib/artwork-url';
import { fetchUpstream } from '@/lib/fetch-utils';
import { parseHgCoverReference, readHgCover } from '@/lib/hg-cover';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const cover = parseHgCoverReference(HG_COVER_PATH + new URL(req.url).search);
  if (!cover) return new Response(null, { status: 400 });

  try {
    const upstream = await fetchUpstream(cover.url, { signal: req.signal, headers: { Accept: 'image/*,*/*;q=0.8' } });
    const image = await readHgCover(upstream, cover.settings);
    if (image) return new Response(image.bytes, { headers: {
      'Content-Type': image.type, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
    } });
  } catch { /* The client can fall back to its other artwork candidates. */ }
  return new Response(null, { status: 502 });
}
