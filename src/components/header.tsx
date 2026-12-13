'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ThemeToggle } from './theme';
import { openSettings } from './source-manager';
import { DownloadNav } from './download-manager';
import { Icon } from './icon';
import { SearchHistoryDropdown, useSearchHistory } from './search-history';
import { cn } from '@/lib/utils';
import { FollowNav } from './follow-nav';
import { VideoCacheControl } from './video-cache-manager';
import { ServerControl } from './server-control';
import { UpdateNav } from './app-update-manager';
import { useDesktopMedia } from './use-desktop-media';
import { RECOMMEND_CATEGORIES as CATALOG_CATEGORIES, type RecommendKind } from '@/lib/recommend-catalog';
import { LibraryMediaNav } from './books/library-media-manager';
import type { BookContentType } from '@/lib/books/types';
import { useAdultPageEnabled, useAuth } from './auth';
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
  const adultPageEnabled = useAdultPageEnabled();
  const { lanCategories, verified } = useAuth();
  const catalogCategories = lanCategories ? CATALOG_CATEGORIES.filter(category => lanCategories.includes(category.id)) : CATALOG_CATEGORIES;
  const router = useRouter();
  const pathname = usePathname();
  const inAdult = pathname === '/adult';
  const inLibrary = pathname.startsWith('/library');
  const inHongguo = pathname === '/short-drama';
  const [query, setQuery] = useState(initialQuery);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const [suggestQuery, setSuggestQuery] = useState('');
  const [suggestIndex, setSuggestIndex] = useState(-1);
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
  const showSettings = () => {
    if (moreRef.current) {
      moreRef.current.open = false;
      moreRef.current.querySelector('summary')?.focus();
    }
    openSettings();
  };
  const navigate = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const count = catalogCategories.length;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (index + (event.key === 'ArrowLeft' ? count - 1 : 1)) % count;
    onCatalogKind?.(catalogCategories[next].id);
    document.getElementById(`recommend-category-${catalogCategories[next].id}`)?.focus();
  };
  // 与首页搜索框共用同一套「最近搜索」下拉逻辑
  const searchHistory = useSearchHistory(query);
  const withSearchHistory = !inLibrary && !onSearch;
  const withSuggestions = inHongguo && showSearch && !!onSearch;
  const term = query.trim();
  const wantsSuggestions = withSuggestions && suggestOpen && !composing && !!term && term !== initialQuery;
  useEffect(() => {
    if (!wantsSuggestions) return;
    const timer = window.setTimeout(() => setSuggestQuery(term), 350);
    return () => window.clearTimeout(timer);
  }, [wantsSuggestions, term]);
  const suggestions = useQuery({
    queryKey: ['short-drama-suggest', suggestQuery],
    queryFn: () => window.libreTVDesktop!.hongguoBridge('suggest', { query: suggestQuery }),
    enabled: wantsSuggestions && term === suggestQuery,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const suggested = wantsSuggestions && term === suggestQuery ? suggestions.data ?? [] : [];
  const hasSuggestions = suggested.length > 0;
  const dropdownId = withSuggestions ? 'header-short-suggestions' : 'header-search-history';
  const expanded = hasSuggestions || (withSearchHistory && searchHistory.visible);
  const activeIndex = withSuggestions ? suggestIndex : searchHistory.activeIndex;
  const showCatalogTabs = Boolean(catalogCategories.length && catalogKind && onCatalogKind && !initialQuery);
  const searchLabel = inAdult ? '搜索 H 片库' : inHongguo ? '搜索短剧' : inLibrary ? '搜索书名或作者' : '搜索影片';

  const submitSearch = (text: string) => {
    const q = text.trim().slice(0, 100);
    if (onSearch) {
      setSuggestOpen(false);
      setSuggestIndex(-1);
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
    setSuggestOpen(false);
    setSuggestIndex(-1);
    if (initialQuery) submitSearch('');
  };

  const pickHistory = (text: string) => {
    setQuery(text);
    submitSearch(text);
  };
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || composing) return;
    if (withSearchHistory) {
      searchHistory.onKeyDown(e, pickHistory);
      return;
    }
    if (!withSuggestions) return;
    if (e.key === 'Escape' && suggestOpen) {
      if (hasSuggestions) e.preventDefault();
      setSuggestOpen(false);
      setSuggestIndex(-1);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      setSuggestOpen(true);
      if (!hasSuggestions) return;
      e.preventDefault();
      setSuggestIndex(index => e.key === 'ArrowDown' ? (index + 1) % suggested.length
        : index <= 0 ? suggested.length - 1 : index - 1);
    } else if (e.key === 'Enter' && suggested[suggestIndex]) {
      e.preventDefault();
      pickHistory(suggested[suggestIndex]);
    }
  };

  return (
    <>
      <header className={cn('site-header', inLibrary && 'library-site-header', desktopMedia && 'mac-titlebar')}>
        <div className="site-header-inner">
          <Link href="/" aria-label="YYTV 首页" className="brand-wordmark">YY<span>TV</span></Link>
          <HeaderLink href="/" active={pathname === '/' && !initialQuery && (!catalogKind || catalogKind === 'featured')}>首页</HeaderLink>
          {showCatalogTabs && onCatalogKind && <div role="tablist" aria-label="推荐分类" className="catalog-nav">{catalogCategories.map((category, index) => <button key={category.id} type="button" role="tab" id={`recommend-category-${category.id}`} aria-controls="recommend-catalog-panel" aria-selected={catalogKind === category.id} tabIndex={catalogKind === category.id || (catalogKind === 'featured' && index === 0) ? 0 : -1} onKeyDown={(event) => navigate(event, index)} onClick={() => onCatalogKind(category.id)}>{category.label}</button>)}</div>}
          {!showCatalogTabs && catalogCategories.length > 0 && (desktopMedia || inLibrary || inHongguo || inAdult || lanCategories) && <div className="catalog-nav">{catalogCategories.map(c => <HeaderLink key={c.id} href={`/?kind=${c.id}`} active={catalogKind === c.id}>{c.label}</HeaderLink>)}</div>}
          {desktopMedia && <HeaderLink href={shortDramaHref} active={inHongguo}>短剧</HeaderLink>}
          {verified && lanCategories?.includes('short') && <a href="/short-drama" className="header-link" target="_blank" rel="noreferrer">短片</a>}
          {adultPageEnabled && <HeaderLink href="/adult" active={inAdult}>H</HeaderLink>}
          {(!lanCategories || lanCategories.includes('library')) && <HeaderLink href="/library" active={inLibrary}>图书馆</HeaderLink>}


          {showSearch && (
            <form
              className="topbar-search"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                if (!composing) submitSearch(query);
              }}
            >
              <div ref={searchHistory.containerRef} className="relative" onBlur={withSuggestions ? event => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setSuggestOpen(false);
                  setSuggestIndex(-1);
                }
              } : undefined}>
                <button type="submit" className="topbar-search-submit" aria-label="搜索" data-tooltip="搜索"><Icon name="search" className="topbar-search-icon" /></button>
                <input
                  className={cn(
                    'input w-full h-9',
                    (query || initialQuery) && 'has-search-clear',
                    // 展开时：上圆角与外框沿用聚焦样式，底边改为内部分隔线，与下拉拼成同一面板
                    expanded &&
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
                    if (withSuggestions) {
                      setSuggestOpen(true);
                      setSuggestIndex(-1);
                    }
                  }}
                  onFocus={withSuggestions ? () => setSuggestOpen(true) : withSearchHistory ? searchHistory.onFocus : undefined}
                  onCompositionStart={withSuggestions ? () => setComposing(true) : undefined}
                  onCompositionEnd={withSuggestions ? () => setComposing(false) : undefined}
                  onKeyDown={onSearchKey}
                  role={withSearchHistory || withSuggestions ? 'combobox' : undefined}
                  aria-expanded={withSearchHistory || withSuggestions ? expanded : undefined}
                  aria-controls={expanded ? dropdownId : undefined}
                  aria-autocomplete={withSearchHistory || withSuggestions ? 'list' : undefined}
                  aria-activedescendant={expanded && activeIndex >= 0 ? `${dropdownId}-${activeIndex}` : undefined}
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
                {hasSuggestions && (
                  <SearchHistoryDropdown id={dropdownId} label="短剧搜索联想" matches={suggested.map(text => ({ text }))}
                    activeIndex={suggestIndex} onPick={pickHistory} />
                )}
              </div>
            </form>
          )}

          <nav aria-label="主导航" className="topbar-tools">
            <FollowNav defaultCategory={inLibrary ? 'books' : undefined} />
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
                <button type="button" className="topbar-menu-action" onClick={showSettings}><Icon name="gear" /><span>设置</span></button>
                <HeaderLink href="/live" active={pathname === '/live'}>直播</HeaderLink>
                <HeaderLink href="/about" active={pathname === '/about'}>关于</HeaderLink>
                <ThemeToggle showLabel />
              </div>
            </details>
          </nav>
        </div>
      </header>

    </>
  );
}

export function SearchClearButton({ onClick }: { onClick: () => void }) {
  return <button type="button" className="search-clear-button" aria-label="清空搜索" title="清空搜索" onClick={onClick}>
    <Icon name="close" className="w-4 h-4" />
  </button>;
}

function HeaderLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'header-link', active && 'is-active'
      )}
    >
      {children}
    </Link>
  );
}
