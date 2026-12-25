export interface CaptchaCandidate { text: string; model: 'old' | 'beta'; score: number }
/** Count independent models, not correlated image variants. Model confidence is not comparable across models. */
export function selectCaptchaCandidate(candidates: CaptchaCandidate[]): string {
  const votes = new Map<string, Map<string, number>>();
  for (const c of candidates) {
    if (!Number.isFinite(c.score) || c.score < 0.15) continue;
    const models = votes.get(c.text) || new Map<string, number>(); models.set(c.model, Math.max(models.get(c.model) || 0, c.score)); votes.set(c.text, models);
  }
  return [...votes].sort((a, b) => b[1].size - a[1].size || Math.min(...b[1].values()) - Math.min(...a[1].values()))[0]?.[0] || '';
}
