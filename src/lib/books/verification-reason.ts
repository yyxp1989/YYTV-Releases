export type BookAutomaticFailure = 'unrecognized' | 'model-error' | 'rejected';
export type BookAutomaticOutcome = BookAutomaticFailure | 'accepted';
export interface BookAutomaticVerification { reason: BookAutomaticFailure; attempts: number }

const labels: Record<BookAutomaticFailure, string> = {
  unrecognized: '未能识别出有效验证码',
  'model-error': '本地验证码识别暂不可用',
  rejected: '网站未接受自动识别结果',
};
export function automaticVerificationMessage(info?: BookAutomaticVerification): string {
  if (!info || !Object.hasOwn(labels, info.reason)) return '自动识别未通过';
  const attempts = Number.isInteger(info.attempts) && info.attempts >= 1 && info.attempts <= 2 ? `（已尝试 ${info.attempts} 次）` : '';
  return labels[info.reason] + attempts;
}
