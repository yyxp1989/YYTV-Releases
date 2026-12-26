'use client';
import { useEffect, useState } from 'react';
import { localCalendarDate } from '@/lib/premiere-calendar';

/** Follow the device's date across midnight and sleep without hydration-time date differences. */
export function useLocalCalendarDate(): string {
  const [date, setDate] = useState('');
  useEffect(() => {
    const update = () => setDate(localCalendarDate()); update();
    const timer = setInterval(update, 60000);
    window.addEventListener('focus', update); document.addEventListener('visibilitychange', update);
    return () => { clearInterval(timer); window.removeEventListener('focus', update); document.removeEventListener('visibilitychange', update); };
  }, []);
  return date;
}
