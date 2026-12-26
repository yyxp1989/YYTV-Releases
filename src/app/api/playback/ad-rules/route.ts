import { guardRequest } from '@/lib/api-guard';
import { adRuleStore } from '@/lib/ad-rule-store';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  const current = await adRuleStore.get(); void adRuleStore.refresh();
  return Response.json({ version: current.version }, { headers: { 'Cache-Control': 'no-store' } });
}
