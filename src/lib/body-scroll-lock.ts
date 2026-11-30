interface ScrollLock {
  owners: number;
  before: { property: string; value: string; priority: string }[];
}
const locks = new WeakMap<HTMLElement, ScrollLock>();

/** Modal transitions may overlap and unmount in any order; only the final owner restores scrolling. */
export function lockBodyScroll(body: HTMLElement = document.body): () => void {
  let lock = locks.get(body);
  if (!lock) {
    lock = { owners: 0, before: ['overflow', 'overflow-x', 'overflow-y'].map(property => ({ property, value: body.style.getPropertyValue(property), priority: body.style.getPropertyPriority(property) })) };
    locks.set(body, lock);
    body.style.setProperty('overflow', 'hidden');
  }
  lock.owners++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--lock.owners) return;
    locks.delete(body);
    body.style.removeProperty('overflow');
    for (const { property, value, priority } of lock.before) {
      if (value) body.style.setProperty(property, value, priority);
      else body.style.removeProperty(property);
    }
  };
}
