import type { Achievement } from '@/lib/achievements';
import { Icon } from './icon';

const artwork: Record<string, string> = {
  'first-finish':'M9 17h6l1-3a7 7 0 1 0-8 0zM10 21h4M12 17v-6l-2-2m2 2 2-2',
  'first-short':'M4 5v14l10-7zM17 5v14',
  'first-comic':'M2 4h20v14H10l-5 4v-4H2zM8 9h.1M16 9h.1M9 13q3 3 6 0',
  'first-ai':'M12 2v4M4 7h16v13H4zM1 12v3m22-3v3M9 12v2m6-2v2M10 17h4',
  'new-taste':'M12 2a10 10 0 1 0 .1 0M16 8l-6 2-2 6 6-2z',
  retro:'M4 4h16v16H4zM8 1l4 3 4-3M7 9h7v7H7zM17 10h.1M17 14h.1',
  'hidden-gem':'M2 9l5-6h10l5 6-10 12zM2 9h20M12 21 8 9l4-6 4 6z',
  'recommend-hit':'M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5M12 12l9-9m-4 0v4h4',
  'shared-finish':'M2 11V6q4-4 9 0v5m2 0V6q5-4 9 0v5M2 14h9v4H2zm11 0h9v4h-9zM4 18v3m16-3v3',
  'short-regular':'M4 6h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4zM14 6v2m0 3v2m0 3v2',
  'short-projectionist':'M3 11h12v9H3zM15 14l6-3v9l-6-3M6 4a3 3 0 1 0 .1 0m6 0a3 3 0 1 0 .1 0',
  'short-hundred':'M3 4h18v16H3zM6 9l2-1v8m3-8h3v8h-3zm6 0h2v8h-2z',
  'short-ten-seasons':'M3 6h18v14H3zM6 3h12M7 11l2-2v8m4-8h4v8h-4z',
  'short-five-series':'M3 19V8h3v11m3 0V4h3v15m4 0L14 7l3-1 3 12M2 21h20',
  'short-comic-hundred':'M3 4h18v16H3zM3 11h18M11 4v7m4 0v9M6 16l2-2 4 4M15 7h3',
  'short-dungeon':'M4 21V10a8 8 0 0 1 16 0v11h-5v-9a3 3 0 0 0-6 0v9zM12 2v4M4 10h4m8 0h4',
  'short-squad':'M12 3a3 3 0 1 0 .1 0M6 20v-3a6 6 0 0 1 12 0v3M4 7a2 2 0 1 0 .1 0M20 7a2 2 0 1 0 .1 0M2 19v-2q0-3 4-3m16 5v-2q0-3-4-3',
  'short-beasts':'M5 17q7-14 14 0 2 6-7 3-9 3-7-3zM4 8a2 2 0 1 0 .1 0M10 3a2 2 0 1 0 .1 0M16 3a2 2 0 1 0 .1 0M21 8a2 2 0 1 0 .1 0',
  'short-stockpile':'M3 9l9-6 9 6v12H3zM7 21v-6h10v6m-5-6v6M9 15v-5h6v5',
  'short-dynasty':'M2 10q6 1 10-6 4 7 10 6l-3 3H5zM12 2v2M6 13v7m12-7v7M3 21h18m-11 0v-5h4v5',
  'short-live-love':'M3 5h18v14H3zM3 9h18M7 5v4m5-4v4m5-4v4M12 17q-7-4 0-5 7 1 0 5z',
  'short-four-seasons':'M4 3h7v7H4zM13 3h7v7h-7zM4 12h7v7H4zM13 12h7v7h-7zM7 22h10',
  'short-thousand':'M5 21V3m0 1h14l-3 4 3 4H5M9 16h11m-9 4h7',
  'short-finale':'M3 4h18v16H3zM7 4v16m10-16v16M10 12l1.5 2 3.5-4',
  'short-length-variety':'M3 20h18M5 17v-3m5 3V9m4 8v-5m5 5V4',
  'short-five-marathons':'M3 6h8m-8 5h5m-5 5h4m6-11h7v9h-5l-3 5h-4m7-5-3-4',
  'short-challenge-trio':'M3 20h6v-5h6v-5h6V4m-6 0h6m-17 7 3 3 5-6',
  'short-comic-survival':'M2 20 9 5l4 9 4-7 5 13zM6 12l3 2 2-3M16 3h.1',
  'short-time-travel':'M5 3h14M5 21h14M7 3v5l10 8v5M17 3v5L7 16v5M10 18h4',
  'short-comedy-live':'M3 4q9 4 18 0 0 14-9 17Q3 18 3 4zM7 11q1-2 3 0m4 0q1-2 3 0M9 14q3 5 6 0z',
  'short-imagination':'M13 2 4 14h7l-1 8 10-13h-8z',
  'short-switch':'M3 7h17l-4-4M21 17H4l4 4',
  'short-road':'M9 3 2 21M15 3l7 18M12 5v2m0 4v2m0 4v4',
  'short-spirit-lantern':'M12 2v3M7 5h10M7 5Q0 11 7 17h10q7-6 0-12M10 5q-4 6 0 12m4-12q4 6 0 12M12 17v5m-3-4v2m6-2v2',
  'short-spirit-scroll':'M6 3h12v14H6zM6 3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14v-4h-2M14 6a4 4 0 1 0 1 7 5 5 0 0 1-1-7z',
  'short-detective':'M10 3a7 7 0 1 0 .1 0M15 15l6 6M7 10l2 2 4-4',
  'short-apocalypse':'M4 7h16v13H4zM9 7V4h6v3M9 13h6m-3-3v6',
  'short-martial':'M3 3l5 1 12 13-3 3L4 8zM13 20l7-7M3 21l8-8M15 9l5-6-1 5-2 3M4 14l6 6',
  'short-cultivation':'M12 2Q4 12 12 21 20 12 12 2zM8 11 2 8q1 12 10 13 9-1 10-13l-6 3',
  'short-second-chance':'M4 4v6h6M4 10a8.5 8.5 0 1 1 2 8M12 8v5l3 2',
  'short-space':'M12 5a7 7 0 1 0 .1 0M5 12C-11 28 35-1 18 9',
  'short-court':'M2 9l10-6 10 6H2zM5 12v7m5-7v7m4-7v7m5-7v7M2 21h20',
  'short-rivals':'M2 18l7-7 4 4 8-10M14 5h7v7',
  'short-historical':'M3 21V9h18v12H3zM3 9l9-6 9 6M9 21v-5a3 3 0 0 1 6 0v5',
  'short-workplace':'M3 7h18v13H3zM8 7V4h8v3M3 11l9 3 9-3M12 12v4',
  'short-fantasy-comic':'M9 4q0 8 7 9-7 1-7 9-1-8-7-9 6-1 7-9zM18 2v7m-3-4h6M18 16v5m-2-2h4',
  'short-romance-period':'M12 21C-9 8 8-2 12 8 16-2 33 8 12 21z',
};

export function AchievementIcon({ badge }: { badge: Achievement }) {
  return <span className="achievement-medal" data-theme={badge.theme} aria-hidden="true">
    {artwork[badge.art ?? badge.id] ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={artwork[badge.art ?? badge.id]} />
    </svg> : <Icon name="trophy" />}
  </span>;
}
