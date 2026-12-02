'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ThemeToggle } from './theme';
import { SourceManagerDrawer } from './source-manager';
import { HistoryPanel } from './history-panel';
import { DownloadNav } from './download-manager';
import { Icon } from './icon';
import { SearchHistoryDropdown, useSearchHistory } from './search-history';
import { cn } from '@/lib/utils';
import { FollowNav } from './follow-nav';
import { VideoCacheControl } from './video-cache-manager';
import { ServerControl } from './server-control';
import { UpdateNav } from './app-update-manager';
import { useHghubHidden } from './hghub-visibility';
import { markHghubEntry } from '@/lib/hghub-entry';
import { useDesktopMedia } from './use-desktop-media';
import { RECOMMEND_CATEGORIES as CATALOG_CATEGORIES, type RecommendKind } from '@/lib/recommend-catalog';
import { LibraryMediaNav } from './books/library-media-manager';
import type { BookContentType } from '@/lib/books/types';
import { useAppStore } from '@/lib/store';
import { headerSearchHref } from '@/lib/header-search';


/** 顶部导航：分类、搜索与常用工具；设置收纳在更多菜单中。 */
export function Header({ showSearch = false, catalogKind, onCatalogKind, initialQuery = '', shortDramaHref = '/short-drama', searchPlaceholder, libraryCacheKind = 'text', onSearch }: {
  showSearch?: boolean;
  catalogKind?: RecommendKind | 'featured';
  onCatalogKind?: (kind: RecommendKind | 'featured') => void;
  initialQuery?: string;
  shortDramaHref?: string;
  searchPlaceholder?: string;
  libraryCacheKind?: BookContentType;
  onSearch?: (query: string) => void;
}) {
  const desktopMedia = useDesktopMedia();
  const adultPageEnabled = useAppStore(state => state.adultPageEnabled);
  const hghubHidden = useHghubHidden();
  const router = useRouter();
  const pathname = usePathname();
  const inAdult = pathname === '/adult';
  const inLibrary = pathname.startsWith('/library');
  const inHghub = pathname === '/hghub';
  const inHongguo = pathname === '/short-drama';
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const moreRef = useRef<HTMLDetailsElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => setQuery(initialQuery), [initialQuery]);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) moreRef.current.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);
  const openSettings = () => {
    if (moreRef.current) {
      moreRef.current.open = false;
      moreRef.current.querySelector('summary')?.focus();
    }
    setSettingsOpen(true);
  };
  const navigate = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? 2 : (index + (event.key === 'ArrowLeft' ? 2 : 1)) % 3;
    onCatalogKind?.(CATALOG_CATEGORIES[next].id);
    document.getElementById(`recommend-category-${CATALOG_CATEGORIES[next].id}`)?.focus();
  };
  // 与首页搜索框共用同一套「最近搜索」下拉逻辑
  const searchHistory = useSearchHistory(query);
  const withSearchHistory = !inLibrary && !onSearch;
  const showCatalogTabs = Boolean(catalogKind && onCatalogKind && !initialQuery);
  const searchLabel = inAdult ? '搜索成人片库' : inHongguo ? '搜索短剧' : inLibrary ? '搜索书名或作者' : '搜索影片';

  const submitSearch = (text: string) => {
    const q = text.trim().slice(0, 100);
    if (onSearch) {
      onSearch(q);
      return;
    }
    searchHistory.close();
    if (!q && !initialQuery) return;
    const href = headerSearchHref(new URL(window.location.href), q, catalogKind);
    if (q) router.push(href);
    else router.replace(href);
    // 顶栏搜索一并写入最近搜索（此前只有首页会记录）
    if (q && withSearchHistory) searchHistory.record(q);
  };

  const clearSearch = () => {
    setQuery('');
    searchInput.current?.focus({ preventScroll: true });
    searchHistory.close();
    if (initialQuery) submitSearch('');
  };

  const pickHistory = (text: string) => {
    setQuery(text);
    submitSearch(text);
  };

  return (
    <>
      <header className={cn('site-header', inLibrary && 'library-site-header', desktopMedia && 'mac-titlebar')}>
        <div className="site-header-inner">
          <Link href="/" aria-label="YYTV 首页" className="brand-wordmark">YY<span>TV</span></Link>
          <HeaderLink href="/" active={pathname === '/' && !initialQuery && (!catalogKind || catalogKind === 'featured')}>首页</HeaderLink>
          {showCatalogTabs && onCatalogKind && <div role="tablist" aria-label="推荐分类" className="catalog-nav">{CATALOG_CATEGORIES.map((category, index) => <button key={category.id} type="button" role="tab" id={`recommend-category-${category.id}`} aria-controls="recommend-catalog-panel" aria-selected={catalogKind === category.id} tabIndex={catalogKind === category.id || (catalogKind === 'featured' && index === 0) ? 0 : -1} onKeyDown={(event) => navigate(event, index)} onClick={() => onCatalogKind(category.id)}>{category.label}</button>)}</div>}
          {!showCatalogTabs && (desktopMedia || inLibrary || inHghub || inHongguo || inAdult) && <div className="catalog-nav">{CATALOG_CATEGORIES.map(c => <HeaderLink key={c.id} href={`/?kind=${c.id}`} active={catalogKind === c.id}>{c.label}</HeaderLink>)}</div>}
          {desktopMedia && <HeaderLink href={shortDramaHref} active={inHongguo}>短剧</HeaderLink>}
          {adultPageEnabled && <HeaderLink href="/adult" active={inAdult}>成人</HeaderLink>}
          <HeaderLink href="/library" active={inLibrary}>图书馆</HeaderLink>
          {desktopMedia && hghubHidden === false && <HeaderLink href="/hghub" active={inHghub} onNavigate={inHghub ? undefined : markHghubEntry}>HGhub</HeaderLink>}


          {showSearch && (
            <form
              className="topbar-search"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                submitSearch(query);
              }}
            >
              <div ref={searchHistory.containerRef} className="relative">
                <button type="submit" className="topbar-search-submit" aria-label="搜索" data-tooltip="搜索"><Icon name="search" className="topbar-search-icon" /></button>
                <input
                  className={cn(
                    'input w-full h-9',
                    (query || initialQuery) && 'has-search-clear',
                    // 展开时：上圆角与外框沿用聚焦样式，底边改为内部分隔线，与下拉拼成同一面板
                    withSearchHistory && searchHistory.visible &&
                      'rounded-b-none border-accent border-b-line bg-surface-raised focus-visible:ring-0'
                  )}
                  id="global-search"
                  ref={searchInput}
                  aria-label={searchLabel}
                  placeholder={searchPlaceholder ?? (inHongguo ? '搜索短剧…' : inLibrary ? '搜索书名、作者…' : '搜索影片...')}
                  type="search"
                  value={query}
                  maxLength={100}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    searchHistory.resetActive();
                  }}
                  onFocus={withSearchHistory ? searchHistory.onFocus : undefined}
                  onKeyDown={withSearchHistory ? (e) => searchHistory.onKeyDown(e, pickHistory) : undefined}
                  role={withSearchHistory ? 'combobox' : undefined}
                  aria-expanded={withSearchHistory ? searchHistory.visible : undefined}
                  aria-controls={withSearchHistory ? 'header-search-history' : undefined}
                  aria-autocomplete={withSearchHistory ? 'list' : undefined}
                  aria-activedescendant={
                    withSearchHistory && searchHistory.visible && searchHistory.activeIndex >= 0
                      ? `header-search-history-${searchHistory.activeIndex}`
                      : undefined
                  }
                />
                {(query || initialQuery) && <SearchClearButton onClick={clearSearch} />}
                {withSearchHistory && searchHistory.visible && (
                  <SearchHistoryDropdown
                    id="header-search-history"
                    matches={searchHistory.matches}
                    activeIndex={searchHistory.activeIndex}
                    onPick={pickHistory}
                    onRemove={searchHistory.remove}
                    onClearAll={searchHistory.clearAll}
                  />
                )}
              </div>
            </form>
          )}

          <nav aria-label="主导航" className="topbar-tools">
            <FollowNav defaultCategory={inLibrary ? 'books' : undefined} />
            {!inLibrary && <IconButton label="观看历史" onClick={() => setHistoryOpen(true)}>
              <Icon name="clock" />
            </IconButton>}
            {inLibrary ? desktopMedia && <LibraryMediaNav cacheKind={libraryCacheKind} /> : <>
              <VideoCacheControl />
              {desktopMedia && <DownloadNav />}
            </>}
            <ServerControl />
            <UpdateNav />
            <details
              ref={moreRef}
              className="topbar-more"
              onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false; }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && event.currentTarget.open) {
                  event.preventDefault(); event.stopPropagation();
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                } else if (event.key === 'ArrowDown' && event.target === event.currentTarget.querySelector('summary')) {
                  event.preventDefault(); event.currentTarget.open = true;
                  event.currentTarget.querySelector<HTMLButtonElement>('.topbar-menu button')?.focus();
                }
              }}
            >
              <summary aria-label="更多功能" data-tooltip="更多功能">•••</summary>
              <div className="topbar-menu" role="group" aria-label="更多功能选项">
                <button type="button" className="topbar-menu-action" onClick={openSettings}><Icon name="gear" /><span>设置</span></button>
                <HeaderLink href="/live" active={pathname === '/live'}>直播</HeaderLink>
                <HeaderLink href="/about" active={pathname === '/about'}>关于</HeaderLink>
                <ThemeToggle showLabel />
              </div>
            </details>
          </nav>
        </div>
      </header>

      <SourceManagerDrawer open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <HistoryPanel open={historyOpen} onClose={() => setHistoryOpen(false)} />
    </>
  );
}

export function SearchClearButton({ onClick }: { onClick: () => void }) {
  return <button type="button" className="search-clear-button" aria-label="清空搜索" title="清空搜索" onClick={onClick}>
    <Icon name="close" className="w-4 h-4" />
  </button>;
}

function HeaderLink({ href, active, children, onNavigate }: { href: string; active: boolean; children: React.ReactNode; onNavigate?: () => void }) {
  return (
    <Link
      href={href}
      onNavigate={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'header-link', active && 'is-active'
      )}
    >
      {children}
    </Link>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      className="p-2 rounded-md text-muted hover:text-content hover:bg-hover transition-colors"
      type="button"
      data-tooltip={label}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
