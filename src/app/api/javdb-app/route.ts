import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { appLogin, appLogout, appStatus } from '@/lib/javdb-app-api';
import { JavDbRateLimitError } from '@/lib/adult-metadata';

export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'private, no-store' };

/** JavDB APP-API 登录态：token 只存本机资料目录，不进入设置同步或日志。 */
export async function GET(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  return NextResponse.json(await appStatus(), { headers: noStore });
}

export async function POST(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  let body: { username?: unknown; password?: unknown };
  try { body = await request.json(); } catch { return jsonError('请求格式错误', 400); }
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || username.length > 120 || !password || password.length > 200) return jsonError('账号或密码无效', 400);
  try {
    return NextResponse.json(await appLogin(username, password, request.signal), { headers: noStore });
  } catch (error) {
    if (error instanceof JavDbRateLimitError) return NextResponse.json({ error: 'JavDB 暂停访问，请稍后重试', retryAt: error.retryAt }, {
      status: 429, headers: { ...noStore, 'Retry-After': String(Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000))) },
    });
    return jsonError(error instanceof Error ? error.message.slice(0, 160) : '登录失败', 401);
  }
}

export async function DELETE(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  await appLogout();
  return NextResponse.json({ configured: false, signedOut: true }, { headers: noStore });
}
