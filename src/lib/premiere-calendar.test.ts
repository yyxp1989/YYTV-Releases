import { expect, it } from 'vitest';
import { isCalendarDate, localCalendarDate, premiereMonth, premiereStatus } from './premiere-calendar';

it('uses the device calendar date rather than converting local midnight into another UTC day', () => {
  expect(localCalendarDate(new Date(2026, 9, 24, 0, 15))).toBe('2026-10-24');
});
it('calculates exact month, leap-day and year boundaries', () => {
  expect(premiereMonth('2026-10-24')).toEqual({ date: '2026-10-24', month: '2026-10', start: '2026-10-01', end: '2026-11-01', tomorrow: '2026-10-25' });
  expect(premiereMonth('2026-12-31')).toMatchObject({ start: '2026-12-01', end: '2027-01-01', tomorrow: '2027-01-01' });
  expect(premiereMonth('2024-02-28')).toMatchObject({ end: '2024-03-01', tomorrow: '2024-02-29' });
  expect(premiereMonth('2024-02-29')).toMatchObject({ tomorrow: '2024-03-01' });
});
it('rejects impossible dates and excludes other months and unknown premiere dates', () => {
  for (const invalid of ['2026-02-29', '2026-04-31', '2026-13-01', '2026-10', '', undefined]) expect(isCalendarDate(invalid)).toBe(false);
  expect(premiereStatus({ date: '2026-10-24' }, '2026-10-24')).toBe('started');
  expect(premiereStatus({ date: '2026-10-25' }, '2026-10-24')).toBe('upcoming');
  expect(premiereStatus({ date: '1999-10-20' }, '2026-10-24')).toBeUndefined();
  expect(premiereStatus({ date: '2026-11-01' }, '2026-10-24')).toBeUndefined();
  expect(premiereStatus({}, '2026-10-24')).toBeUndefined();
  expect(() => premiereMonth('2026-02-30')).toThrow();
});
