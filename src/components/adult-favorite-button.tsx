'use client';

import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { AdultSection } from '@/lib/adult-catalog';
import { adultItemId, adultItemSource, findAdultFavorite, toggleAdultFavorite } from '@/lib/adult-library';
import type { SearchResultItem } from '@/lib/types';
import { Icon } from './icon';
import { useToast } from './toast';
import { useLanAdultLibrary } from './lan-adult-library';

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
  const lanLibrary = useLanAdultLibrary();
  const localFavorite = saved?.key === queryKey && saved.favorite;
  const sharedFavorite = !!lanLibrary.data?.favorites.some(row => ids.includes(row.id));
  const sharedSource = !!(lanLibrary.data && adultItemSource(lanLibrary.data.sources, item));
  const selected = localFavorite || sharedFavorite;
  const label = selected ? '取消收藏' : '加入收藏';
  return <button type="button" className={variant === 'cover' ? 'adult-card-action'
    : variant === 'detail' ? 'detail-secondary' : 'adult-player-tool'}
    aria-label={label} aria-pressed={selected} disabled={pending || saved?.key !== queryKey || lanLibrary.active && !lanLibrary.data}
    data-player-shortcut-guard={variant === 'rail' ? true : undefined}
    data-tooltip={variant === 'detail' ? undefined : label}
    onClick={async () => {
      setPending(true);
      try {
        if (sharedFavorite || sharedSource && !selected) {
          await lanLibrary.saveFavorite({ item, section, ids, selected: !selected });
        }
        if (localFavorite || !sharedFavorite && !sharedSource) await toggleAdultFavorite(item, section, ids, !selected);
      }
      catch { toast('收藏未能保存，请重试。', 'error'); }
      finally { setPending(false); }
    }}>
    <Icon name={variant === 'cover' ? selected ? 'check' : 'plus' : 'bookmark'} className="h-5 w-5" />
    {variant === 'detail' && (selected ? '已收藏' : '收藏')}
  </button>;
}
