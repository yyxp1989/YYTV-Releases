import { isCalendarDate } from './premiere-calendar';

export const ANIME_WEEKDAYS = ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];
export const ANIME_SCHEDULE_SELECTIONS = ['today', '1', '2', '3', '4', '5', '6', '7', 'all'] as const;
export type AnimeScheduleSelection = (typeof ANIME_SCHEDULE_SELECTIONS)[number];
export function animeScheduleSelection(value: string | null): AnimeScheduleSelection {
  return ANIME_SCHEDULE_SELECTIONS.includes(value as AnimeScheduleSelection) ? value as AnimeScheduleSelection : 'today';
}
export function animeDiscoverySection(view: 'ranking' | 'schedule', day: string | null): 'ranking' | 'today' | 'schedule' {
  return view === 'ranking' ? 'ranking' : animeScheduleSelection(day) === 'today' ? 'today' : 'schedule';
}
export function animeWeek(date: string): { weekday: number; date: string }[] {
  if (!isCalendarDate(date)) return [];
  const current = new Date(`${date}T00:00:00Z`), today = current.getUTCDay() || 7;
  current.setUTCDate(current.getUTCDate() - today + 1);
  return ANIME_WEEKDAYS.map((_, index) => {
    const day = new Date(current); day.setUTCDate(day.getUTCDate() + index);
    return { weekday: index + 1, date: day.toISOString().slice(0, 10) };
  });
}
export function animeScheduleDay(value: string | null, date: string): number | 'all' {
  const selected = animeScheduleSelection(value);
  if (selected === 'all') return 'all';
  if (selected !== 'today') return Number(selected);
  return isCalendarDate(date) ? new Date(`${date}T00:00:00Z`).getUTCDay() || 7 : 1;
}
