import type { hongguoReservationDate } from '@/lib/hongguo';

export function HongguoReservationDate({ date, online }: { date: ReturnType<typeof hongguoReservationDate>; online: boolean }) {
  if (!date) return null;
  if (!date.dateTime) return <span className="hongguo-reservation-date">{date.label}</span>;
  return <time dateTime={date.dateTime} className="hongguo-reservation-date" aria-label={`${online ? '上线' : '预计上线'}日期 ${date.label}`}>{date.label}</time>;
}
