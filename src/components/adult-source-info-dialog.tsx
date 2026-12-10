'use client';

import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { itemMovieNumber } from '@/lib/adult-movie-number';
import { plainSynopsis } from '@/lib/synopsis';
import type { SearchResultItem, VideoInfo } from '@/lib/types';
import { AdultSourcePoster } from './adult-source-poster';
import { Icon } from './icon';
import { useFocusTrap } from './use-focus-trap';

export function AdultSourceInfoDialog({ item, info, episodeCount, status, onClose }: {
  item: SearchResultItem;
  info?: VideoInfo | null;
  episodeCount?: number;
  status?: string;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useFocusTrap(true, panel);
  const title = info?.title || item.name;
  const cms = { ...item.cmsMetadata, ...info?.cmsMetadata };
  const date = cms.releaseDate && cms.releaseDate !== cms.updatedDate ? cms.releaseDate : info?.year || item.year;
  const rows = [
    ['点播源', info?.sourceName || item.sourceName],
    ['片源集数', episodeCount ? `共 ${episodeCount} 集` : undefined],
    ['状态', status],
    ['番号', itemMovieNumber({ name: title, cmsMetadata: cms })],
    ['分类', info?.typeName || item.typeName],
    ['发行日期', date],
    ['时长', cms.duration],
    ['制作公司', cms.productionCompany],
    ['主演', info?.actor || item.actor],
  ];
  const synopsis = plainSynopsis(info?.desc || item.desc);
  return createPortal(<div className="cache-modal-backdrop" onClick={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={panel} tabIndex={-1} className="cache-modal adult-source-info-modal" role="dialog" aria-modal="true"
      aria-label="片源资料" onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
      }}>
      <header className="cache-modal-header">
        <h2>片源资料</h2>
        <button type="button" aria-label="关闭片源资料" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="adult-settings-content adult-source-info-body">
        <AdultSourcePoster url={info?.cover || item.pic || cms.alternateCover} title={title} />
        <div className="grid min-w-0 gap-3">
          <h3 className="adult-source-info-title">{title}</h3>
          <dl className="detail-metadata">{rows.map(([label, value]) => value &&
            <div key={label}><dt>{label}</dt><dd className="break-words">{value}</dd></div>)}</dl>
          {synopsis && <p className="whitespace-pre-line break-words">{synopsis}</p>}
        </div>
      </div>
    </section>
  </div>, document.body);
}
