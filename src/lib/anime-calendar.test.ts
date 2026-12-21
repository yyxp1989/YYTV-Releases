import { expect, it } from 'vitest';
import { ANIME_SCHEDULE_SELECTIONS, animeDiscoverySection, animeScheduleDay, animeScheduleSelection, animeWeek } from './anime-calendar';

it('uses an ordered Monday-Sunday week across year and leap-day boundaries', () => {
  expect(animeWeek('2024-12-31').map(day => day.date)).toEqual(['2024-12-30', '2024-12-31', '2025-01-01', '2025-01-02', '2025-01-03', '2025-01-04', '2025-01-05']);
  expect(animeWeek('2024-02-29')[3]).toEqual({ weekday: 4, date: '2024-02-29' });
  expect(animeWeek('2026-03-08').map(day => day.date)).toEqual(['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08']);
  expect(animeWeek('2026-02-30')).toEqual([]);
});
it('normalizes the URL once so navigation and content agree for every valid or invalid value', () => {
  for (const value of [null, '', '0', '8', '01', 'invalid', 'TODAY']) {
    expect(animeScheduleSelection(value)).toBe('today');
    expect(animeDiscoverySection('schedule', value)).toBe('today');
    expect(animeScheduleDay(value, '2026-10-25')).toBe(7);
  }
  for (const value of ANIME_SCHEDULE_SELECTIONS) {
    expect(animeScheduleSelection(value)).toBe(value);
    expect(animeDiscoverySection('schedule', value)).toBe(value === 'today' ? 'today' : 'schedule');
    expect(animeDiscoverySection('ranking', value)).toBe('ranking');
  }
});
it('only the today selection follows midnight; choosing a weekday remains explicit', () => {
  expect(animeScheduleDay('today', '2026-10-25')).toBe(7);
  expect(animeScheduleDay('today', '2026-10-26')).toBe(1);
  expect(animeScheduleDay('7', '2026-10-26')).toBe(7);
  expect(animeScheduleDay('all', '2026-10-26')).toBe('all');
});
it('today follows the device date including Sundays; explicit weekdays and the whole week are linkable', () => {
  for (const value of [null, 'today', '0', '8', 'invalid']) expect(animeScheduleDay(value, '2026-10-25')).toBe(7);
  expect(animeScheduleDay('today', '2026-10-26')).toBe(1);
  expect(animeScheduleDay('3', '2026-10-26')).toBe(3);
  expect(animeScheduleDay('all', '2026-10-26')).toBe('all');
});
