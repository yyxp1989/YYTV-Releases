'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function AdultMasonry({ children }: { children: ReactNode }) {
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
      const columns = Math.max(1, Math.floor((width + gap) / (minimum + gap)));
      const columnWidth = (width - gap * (columns - 1)) / columns;
      grid.style.setProperty('--adult-card-width', `${columnWidth}px`);
      grid.dataset.positioned = 'true';
      const visible = items.filter(item => !item.hidden);
      const heights = visible.map(item => item.getBoundingClientRect().height);
      const bottoms = Array<number>(columns).fill(0);
      visible.forEach((item, index) => {
        const top = Math.min(...bottoms);
        const column = bottoms.indexOf(top);
        item.style.translate = `${column * (columnWidth + gap)}px ${top}px`;
        bottoms[column] = top + heights[index] + gap;
      });
      grid.style.height = `${Math.max(0, Math.max(...bottoms) - gap)}px`;
    };

    layout();
    // Image decoding and expanded source menus can change a card's height after React commits.
    const observer = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; layout(); });
    });
    observer.observe(grid);
    items.forEach(item => observer.observe(item));
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [children]);

  return <div ref={ref} className="adult-masonry">{children}</div>;
}
