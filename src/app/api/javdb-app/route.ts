import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { appLogin, appLoginSaved, appLogout, appStatus, ensureAppLogin, JavDbAppAuthError, JavDbAppCaptchaError } from '@/lib/javdb-app-api';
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
  let body: { username?: unknown; password?: unknown; ensure?: unknown; loginSaved?: unknown; accountId?: unknown; captcha?: unknown; captchaKey?: unknown };
  try { body = await request.json(); } catch { return jsonError('请求格式错误', 400); }
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const captchaCode = typeof body.captcha === 'string' ? body.captcha.trim() : '';
  const captchaKey = typeof body.captchaKey === 'string' ? body.captchaKey.trim() : '';
  const captcha = captchaCode && captchaKey ? { code: captchaCode.slice(0, 16), key: captchaKey.slice(0, 64) } : undefined;
  try {
    if (body.loginSaved === true && body.accountId !== undefined) {
      if (typeof body.accountId !== 'string' || !body.accountId || body.accountId.length > 100) return jsonError('账号无效', 400);
      return NextResponse.json(await appLoginSaved(body.accountId, request.signal, captcha), { headers: noStore });
    }
    if (body.ensure === true || body.loginSaved === true) {
      const interactive = body.loginSaved === true ? { captcha } : undefined;
      return NextResponse.json(await ensureAppLogin(request.signal, interactive), { headers: noStore });
    }
    if (!username || username.length > 120 || !password || password.length > 200) return jsonError('账号或密码无效', 400);
    return NextResponse.json(await appLogin(username, password, request.signal, captcha), { headers: noStore });
  } catch (error) {
    if (error instanceof JavDbRateLimitError) return NextResponse.json({ error: 'JavDB 暂停访问，请稍后重试', retryAt: error.retryAt }, {
      status: 429, headers: { ...noStore, 'Retry-After': String(Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000))) },
    });
    if (error instanceof JavDbAppCaptchaError) return jsonError(error.message, 400);
    if (error instanceof JavDbAppAuthError) return jsonError(error.message.slice(0, 160), 428);
    return jsonError('暂时无法登录 JavDB，请稍后重试。', 502);
  }
}

export async function DELETE(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  await appLogout();
  return NextResponse.json({ configured: false, signedOut: true }, { headers: noStore });
}
