import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { answerBookChallenge, cancelBookChallenge, challengeForSource, BookVerificationRequired } from '@/lib/books/verification';
export const runtime = 'nodejs';
export async function GET(req: Request) {
  const denied = guardRequest(req); if (denied) return denied;
  const id = new URL(req.url).searchParams.get('sourceId') || '', challenge = challengeForSource(id);
  return NextResponse.json(challenge ? { challenge } : { error: '暂无待处理验证码，请先测活此源' }, { status: challenge ? 200 : 404, headers: { 'Cache-Control': 'no-store' } });
}
export async function POST(req: Request) {
  const denied = guardRequest(req); if (denied) return denied;
  try {
    const reader = req.body?.getReader(); if (!reader) throw new Error('请求无效'); let size = 0; const parts: Uint8Array[] = [];
    try { while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 2048) throw new Error('请求过大'); parts.push(value); } } finally { await reader.cancel().catch(() => {}); }
    const body = JSON.parse(Buffer.concat(parts).toString()); if (typeof body.id !== 'string' || !/^[a-f0-9]{48}$/.test(body.id)) throw new Error('验证码标识无效');
    if (body.cancel === true) { cancelBookChallenge(body.id); return NextResponse.json({ cancelled: true }); }
    if (typeof body.answer !== 'string' || body.answer.length > 8) throw new Error('验证码格式不正确');
    const result = await answerBookChallenge(body.id, body.answer.trim(), AbortSignal.any([req.signal, AbortSignal.timeout(20000)]));
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : '验证码处理失败', ...(e instanceof BookVerificationRequired ? { challenge: e.challenge } : {}) }, { status: e instanceof BookVerificationRequired ? 409 : 400, headers: { 'Cache-Control': 'no-store' } }); }
}
