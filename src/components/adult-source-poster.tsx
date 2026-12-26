'use client';

import { useState } from 'react';
import { SmartImage } from './smart-image';

export function AdultSourcePoster({ url, title }: { url?: string; title: string }) {
  const [failed, setFailed] = useState<string>();
  return <span className="adult-source-poster">
    {url && failed !== url ? <SmartImage key={url} url={url} mode="proxy" alt={`${title} 封面`} className="h-full w-full object-contain"
      onExhausted={() => setFailed(url)} /> : <span className="text-sm text-muted">暂无封面</span>}
  </span>;
}
