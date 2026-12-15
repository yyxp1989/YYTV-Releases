import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { addAccount, listAccounts, publicAccount, removeAccount } from '@/lib/javdb-accounts';
import { appLogin, appLogout, appStatus, type JavDbAppStatus } from '@/lib/javdb-app-api';

export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'private, no-store' };

/** JavDB 账号库（多账号）：只返回用户名，密码不出本机接口。 */
export async function GET(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  return NextResponse.json({ accounts: (await listAccounts()).map(publicAccount) }, { headers: noStore });
}

export async function POST(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  let body: { username?: unknown; password?: unknown; captcha?: unknown; captchaKey?: unknown };
  try { body = await request.json(); } catch { return jsonError('请求格式错误', 400); }
  const captchaCode = typeof body.captcha === 'string' ? body.captcha.trim() : '';
  const captchaKey = typeof body.captchaKey === 'string' ? body.captchaKey.trim() : '';
  const added = await addAccount(body.username, body.password);
  if (!added) return jsonError('账号或密码无效（账号最多 10 个）', 400);
  let status: JavDbAppStatus = { configured: false };
  let error: string | undefined;
  try {
    const captcha = captchaCode && captchaKey ? { code: captchaCode.slice(0, 16), key: captchaKey.slice(0, 64) } : undefined;
    status = await appLogin(added.account.username, added.account.password, request.signal, captcha, added.account.id);
  } catch (cause) {
    // 账号仍保留，可用于网页登录预填；APP-API 登录失败时由前端提示。
    error = cause instanceof Error ? cause.message.slice(0, 160) : 'APP-API 登录失败';
  }
  return NextResponse.json({
    accounts: (await listAccounts()).map(publicAccount),
    ...status,
    ...(error ? { error } : {}),
  }, { headers: noStore });
}

export async function DELETE(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  const id = new URL(request.url).searchParams.get('id');
  const active = await appStatus();
  const removed = await removeAccount(id);
  if (!removed) return jsonError('账号不存在', 404);
  if (active.configured && active.accountId === id) await appLogout();
  return NextResponse.json({ accounts: (await listAccounts()).map(publicAccount), status: await appStatus() }, { headers: noStore });
}
