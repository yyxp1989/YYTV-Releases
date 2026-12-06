'use client';

import { useState, type ReactNode } from 'react';
import { Icon } from './icon';

export function AdultTagDirectoryPanel({ name, children }: { name: string; children: () => ReactNode }) {
  const [opened, setOpened] = useState(false);

  return <details className="adult-tag-directory" onToggle={event => setOpened(event.currentTarget.open)}>
    <summary>{name}<Icon name="chevronDown" className="w-4 h-4" /></summary>
    {opened && <div className="adult-tag-directory-groups">{children()}</div>}
  </details>;
}
