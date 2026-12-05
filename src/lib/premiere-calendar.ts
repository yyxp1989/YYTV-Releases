import type { RecommendItem } from './recommend-catalog';

export function localCalendarDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Calendar arithmetic in UTC avoids daylight-saving shifts in date-only filters. */
export function premiereMonth(date: string) {
  if (!isCalendarDate(date)) throw new Error('首播日期无效');
  const month = date.slice(0, 7), start = `${month}-01`;
  const end = new Date(`${start}T00:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 1);
  const tomorrow = new Date(`${date}T00:00:00Z`); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return { date, month, start, end: end.toISOString().slice(0, 10), tomorrow: tomorrow.toISOString().slice(0, 10) };
}

export function premiereStatus(item: Pick<RecommendItem, 'date'>, today: string): 'started' | 'upcoming' | undefined {
  if (!isCalendarDate(item.date) || !isCalendarDate(today) || item.date.slice(0, 7) !== today.slice(0, 7)) return undefined;
  return item.date > today ? 'upcoming' : 'started';
}
