/** Playback keys remain available after clicking transport/episode buttons; Enter activates buttons. */
export function playbackKeyAllowed(event: Pick<KeyboardEvent, 'defaultPrevented' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'target'>): boolean {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey) return false;
  const target = event.target as HTMLElement | null;
  if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="slider"], [data-player-shortcut-guard]')) return false;
  if (typeof document !== 'undefined') {
    const modal = document.querySelector('[aria-modal="true"]');
    if (modal && !modal.closest('.yytv-player')) return false;
  }
  return true;
}
