import { sessionFromCookieHeader } from '@/lib/auth';
import { validateSyncRequest } from '@/lib/user-sync-model';
import { SyncReloadRequired, userStateStore } from '@/lib/user-state-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!sessionFromCookieHeader(request.headers.get('cookie'))) return Response.json({ error: '需要登录' }, { status: 401, headers });
  // Reject cross-origin writes even when a browser automatically attaches a session cookie.
  const origin = request.headers.get('origin');
  try { if (origin && new URL(origin).host !== request.headers.get('host')) throw new Error(); } catch { return Response.json({ error: '访问来源无效' }, { status: 403, headers }); }
  let data;
  try {
    const reader = request.body?.getReader(); if (!reader) throw new Error('请求为空');
    const chunks: Uint8Array[] = []; let size = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > 4 * 1024 * 1024) { await reader.cancel(); return Response.json({ error: '同步请求过大' }, { status: 413, headers }); } chunks.push(value); }
    data = validateSyncRequest(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch { return Response.json({ error: '同步请求格式无效' }, { status: 400, headers }); }
  try { return Response.json(await userStateStore().exchange(data), { headers }); }
  catch (error) { if (error instanceof SyncReloadRequired) return Response.json({ error: error.message }, { status: 409, headers }); console.error('[user-state]', error); return Response.json({ error: '暂时无法保存同步数据，变更已保留在当前设备' }, { status: 500, headers }); }
}
