'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function AdultMasonry({ children, widePosters = false }: { children: ReactNode; widePosters?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid) return;
    const items = Array.from(grid.children) as HTMLElement[];
    let frame = 0;

    const layout = () => {
      const width = grid.clientWidth;
      if (!width) return;
      const style = getComputedStyle(grid);
      const gap = parseFloat(style.columnGap);
      const minimum = parseFloat(style.getPropertyValue('--adult-card-min-width'));
      const maximum = parseFloat(style.getPropertyValue('--adult-card-max-width')) || Infinity;
      const columns = Math.max(1, Math.floor((width + gap) / (minimum + gap)));
      const columnWidth = Math.min(maximum, (width - gap * (columns - 1)) / columns);
      grid.style.setProperty('--adult-card-width', `${columnWidth}px`);
      grid.dataset.positioned = 'true';
      const visible = items.filter(item => !item.hidden);
      const spans = visible.map(item => {
        if (!widePosters) return 1;
        const poster = item.querySelector<HTMLImageElement>('.adult-media-cover img');
        const wide = !!poster && poster.naturalWidth > poster.naturalHeight;
        const span = wide ? Math.min(2, columns) : 1;
        item.dataset.widePoster = String(wide);
        item.style.width = `${span * (columnWidth + gap) - gap}px`;
        return span;
      });
      const heights = visible.map(item => item.getBoundingClientRect().height);
      const bottoms = Array<number>(columns).fill(0);
      visible.forEach((item, index) => {
        const span = spans[index];
        let top = Infinity;
        let column = 0;
        for (let start = 0; start + span <= columns; start++) {
          const candidate = Math.max(...bottoms.slice(start, start + span));
          if (candidate < top) { top = candidate; column = start; }
        }
        item.style.translate = `${column * (columnWidth + gap)}px ${top}px`;
        bottoms.fill(top + heights[index] + gap, column, column + span);
      });
      grid.style.height = `${Math.max(0, Math.max(...bottoms) - gap)}px`;
    };

    layout();
    // Image decoding and expanded source menus can change a card's height after React commits.
    const scheduleLayout = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; layout(); });
    };
    const observer = new ResizeObserver(scheduleLayout);
    observer.observe(grid);
    items.forEach(item => observer.observe(item));
    if (widePosters) grid.addEventListener('load', scheduleLayout, true);
    return () => {
      observer.disconnect();
      grid.removeEventListener('load', scheduleLayout, true);
      cancelAnimationFrame(frame);
    };
  }, [children, widePosters]);

  return <div ref={ref} className="adult-masonry" data-wide-posters={widePosters || undefined}>{children}</div>;
}
