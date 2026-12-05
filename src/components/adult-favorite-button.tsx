'use client';

import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { AdultSection } from '@/lib/adult-catalog';
import { adultItemId, findAdultFavorite, toggleAdultFavorite } from '@/lib/adult-library';
import type { SearchResultItem } from '@/lib/types';
import { Icon } from './icon';
import { useToast } from './toast';

export function AdultFavoriteButton({ item, section, candidates, variant }: {
  item: SearchResultItem;
  section: AdultSection;
  candidates?: SearchResultItem[];
  variant: 'cover' | 'detail' | 'rail';
}) {
  const ids = [...new Set([item, ...(candidates ?? [])].map(row => adultItemId(section, row)))].sort();
  const queryKey = JSON.stringify(ids);
  const saved = useLiveQuery(async () => ({ key: queryKey, favorite: Boolean(await findAdultFavorite(ids)) }), [queryKey]);
  const [pending, setPending] = useState(false);
  const { toast } = useToast();
  const selected = saved?.key === queryKey && saved.favorite;
  const label = selected ? '取消收藏' : '加入收藏';
  return <button type="button" className={variant === 'cover' ? 'adult-card-action'
    : variant === 'detail' ? 'detail-secondary' : 'adult-player-tool'}
    aria-label={label} aria-pressed={selected} disabled={pending || saved?.key !== queryKey}
    data-player-shortcut-guard={variant === 'rail' ? true : undefined}
    data-tooltip={variant === 'detail' ? undefined : label}
    onClick={async () => {
      setPending(true);
      try { await toggleAdultFavorite(item, section, ids); }
      catch { toast('收藏未能保存，请重试。', 'error'); }
      finally { setPending(false); }
    }}>
    <Icon name={variant === 'cover' ? selected ? 'check' : 'plus' : 'bookmark'} className="h-5 w-5" />
    {variant === 'detail' && (selected ? '已收藏' : '收藏')}
  </button>;
}
