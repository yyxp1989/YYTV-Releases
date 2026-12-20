import { expect, it } from 'vitest';
import { selectCaptchaCandidate } from './captcha-candidates';
it('prefers agreement between independent models over a more confident single-model error', () => {
  expect(selectCaptchaCandidate([{ model: 'old', text: '1215', score: .9 }, { model: 'old', text: '1213', score: .5 }, { model: 'beta', text: '1213', score: .74 }])).toBe('1213');
});
it('does not count correlated image variants as independent model votes or accept low confidence', () => {
  const variants = Array.from({ length: 10 }, () => ({ model: 'old' as const, text: 'wrong', score: .8 }));
  expect(selectCaptchaCandidate([...variants, { model: 'beta', text: 'right', score: .9 }])).toBe('right');
  expect(selectCaptchaCandidate([{ model: 'old', text: '1234', score: .1 }, { model: 'beta', text: '1234', score: NaN }])).toBe('');
});
