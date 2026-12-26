import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { fetchAppCaptcha } from '@/lib/javdb-app-api';
import { JavDbRateLimitError } from '@/lib/adult-metadata';

export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'private, no-store' };

/** 与 App 登录页一致：返回图形验证码（base64 GIF）与 captcha_key。 */
export async function POST(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  try {
    return NextResponse.json(await fetchAppCaptcha(request.signal), { headers: noStore });
  } catch (error) {
    if (error instanceof JavDbRateLimitError) return jsonError('JavDB 暂停访问，请稍后重试', 429);
    return jsonError(error instanceof Error ? error.message.slice(0, 160) : '验证码获取失败', 502);
  }
}
