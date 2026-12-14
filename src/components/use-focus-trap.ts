'use client';

import { useEffect, useRef, type RefObject } from 'react';

/** 弹窗内可聚焦元素选择器 */
const FOCUSABLE =
  'a[href], summary, button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableNodes(panel: HTMLElement) {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => {
    // 关闭的 details 仍可能给内部控件返回布局矩形；它们不能进入 Tab 圈闭顺序。
    const visible = element.checkVisibility
      ? element.checkVisibility({ visibilityProperty: true })
      : element.getClientRects().length > 0;
    return visible || element === document.activeElement;
  });
}

/**
 * 弹窗焦点管理：打开时记忆来源并把焦点移入，Tab 在容器内循环（不逃逸到背景页面），
 * 关闭后归还焦点。Drawer 内联实现了同一套逻辑，此处抽出来供其它弹窗（详情 / 换源）复用。
 *
 * @param active 是否处于打开状态（常驻挂载的弹窗传 true 即可）
 * @param containerRef 弹窗面板的 ref（需可聚焦：加 tabIndex={-1}）
 */
export function useFocusTrap(active: boolean, containerRef: RefObject<HTMLElement | null>) {
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    const panel = containerRef.current;
    if (panel) {
      const first = focusableNodes(panel)[0];
      (first ?? panel).focus();
    }
    return () => {
      restoreRef.current?.focus({ preventScroll: true });
      restoreRef.current = null;
    };
  }, [active, containerRef]);

  useEffect(() => {
    if (!active) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const panel = containerRef.current;
      if (!panel) return;
      const nodes = focusableNodes(panel);
      if (nodes.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const current = document.activeElement;
      if (e.shiftKey) {
        if (current === first || !panel.contains(current)) {
          e.preventDefault();
          last.focus();
        }
      } else if (current === last || !panel.contains(current)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [active, containerRef]);
}
