import { expect, it } from 'vitest';
import { lockBodyScroll } from './body-scroll-lock';

function bodyWithStyle(initial: Record<string, [string, string]> = {}) {
  const values = new Map(Object.entries(initial));
  return { style: {
    getPropertyValue: (name: string) => values.get(name)?.[0] || '',
    getPropertyPriority: (name: string) => values.get(name)?.[1] || '',
    setProperty: (name: string, value: string, priority = '') => values.set(name, [value, priority]),
    removeProperty: (name: string) => { const before = values.get(name)?.[0] || ''; values.delete(name); return before; },
  } } as unknown as HTMLElement;
}
it.each([true, false])('keeps overlapping modals locked regardless of closing order (first closes first: %s)', firstClosesFirst => {
  const body = bodyWithStyle(), first = lockBodyScroll(body), second = lockBodyScroll(body);
  (firstClosesFirst ? first : second)();
  expect(body.style.getPropertyValue('overflow')).toBe('hidden');
  (firstClosesFirst ? second : first)();
  expect(body.style.getPropertyValue('overflow')).toBe('');
});
it('handles a third modal arriving during a handoff and duplicate cleanup without releasing another owner', () => {
  const body = bodyWithStyle(), first = lockBodyScroll(body), second = lockBodyScroll(body);
  first(); const third = lockBodyScroll(body); second(); first(); second();
  expect(body.style.getPropertyValue('overflow')).toBe('hidden');
  third(); third(); expect(body.style.getPropertyValue('overflow')).toBe('');
  const again = lockBodyScroll(body); third(); expect(body.style.getPropertyValue('overflow')).toBe('hidden'); again();
  expect(body.style.getPropertyValue('overflow')).toBe('');
});
it('restores pre-existing axis values and important priorities without changing unrelated styles', () => {
  const body = bodyWithStyle({ 'overflow-x': ['clip', 'important'], 'overflow-y': ['scroll', ''], color: ['red', ''] });
  const release = lockBodyScroll(body); release();
  expect(body.style.getPropertyValue('overflow-x')).toBe('clip'); expect(body.style.getPropertyPriority('overflow-x')).toBe('important');
  expect(body.style.getPropertyValue('overflow-y')).toBe('scroll'); expect(body.style.getPropertyValue('color')).toBe('red');
});
it('preserves an existing hidden overflow and isolates different documents', () => {
  const first = bodyWithStyle({ overflow: ['hidden', 'important'] }), second = bodyWithStyle();
  const releaseFirst = lockBodyScroll(first), releaseSecond = lockBodyScroll(second); releaseFirst();
  expect(first.style.getPropertyValue('overflow')).toBe('hidden'); expect(first.style.getPropertyPriority('overflow')).toBe('important');
  expect(second.style.getPropertyValue('overflow')).toBe('hidden'); releaseSecond(); expect(second.style.getPropertyValue('overflow')).toBe('');
});
