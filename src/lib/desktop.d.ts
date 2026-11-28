export {};
import type { LanServerOptions, LanServerStatus } from './lan-server';
import type { AppUpdateStatus } from './app-update';
import type { FollowNotice } from './follow-notifications';
import type { HongguoBounds, HongguoBridge, HongguoCacheKind, HongguoCacheSummary, HongguoDownload, HongguoDownloadAction, HongguoDownloadPrefs, HongguoDownloadPrefsAction, HongguoEvent, HongguoHistoryEntry, HongguoLoginReason, HongguoReservations } from './hongguo';

declare global {
  interface Window {
    libreTVDesktop?: {
      platform: 'macos-arm64';
      hongguoOpen(bounds: HongguoBounds): Promise<void>;
      hongguoBounds(bounds: HongguoBounds): Promise<void>;
      shortDramaLogin(input: HongguoBridge['login-qr'][0]): Promise<HongguoBridge['login-qr'][1]>;
      shortDramaLoginPrompt(dismissed?: boolean): Promise<HongguoLoginReason | null>;
      onShortDramaLoginRequired(callback: (reason: HongguoLoginReason) => void): () => void;
      shortDramaHistory(): Promise<HongguoHistoryEntry[]>;
      shortDramaCache(kind?: HongguoCacheKind): Promise<HongguoCacheSummary>;
      shortDramaDownloads(action?: HongguoDownloadAction, taskId?: string): Promise<HongguoDownload[]>;
      shortDramaDownloadPrefs(input?: HongguoDownloadPrefsAction): Promise<HongguoDownloadPrefs | null>;
      hongguoBridge<K extends keyof HongguoBridge>(action: K, input: HongguoBridge[K][0]): Promise<HongguoBridge[K][1]>;
      onHongguoEvent(callback: (event: HongguoEvent) => void): () => void;
      hghubHidden(): Promise<boolean>;
      hghubSetHidden(hidden: boolean, password?: string): Promise<{ hidden: boolean } | { error: string }>;
      hghubOpen(userEntry?: boolean): Promise<string>;
      onHghubVisibility(callback: (hidden: boolean) => void): () => void;
      httpCacheStatus(): Promise<{ bytes: number; last: { at: number; days: number | 'all'; bytes?: number; count?: number; error?: string } | null }>;
      httpCacheClear(days: 7 | 30 | 'all'): Promise<{ restarting?: boolean; bytes?: number }>;
      legacySources(keys: string[]): Promise<{ sources: import('./types').SourceConfig[] }>;
      bookLoginOpen(source: import('./books/types').BookSource): Promise<import('./books/source-login').BookLoginResult & { error?: string }>;
      bookLoginStatus(source: import('./books/types').BookSource): Promise<import('./books/source-login').BookLoginStatus>;
      bookLoginClear(source: import('./books/types').BookSource): Promise<import('./books/source-login').BookLoginStatus>;
      bookLoginCancel(id: string): Promise<{ cancelled: boolean }>;
      profileStatus(): Promise<{ directory: string; enabled: boolean }>;
      profileChoose(): Promise<{ token: string; directory: string } | null>;
      profileMove(token: string): Promise<{ restarting: boolean }>;
      followNotify(updates: FollowNotice[]): Promise<{ submitted: number; supported: boolean }>;
      shortDramaFollows(force?: boolean, seenId?: string): Promise<HongguoReservations>;
      onShortDramaFollowChange(callback: (reset: boolean) => void): () => void;
      onShortDramaReserved(callback: (title: string) => void): () => void;
      followReady(): Promise<string | null>;
      onFollowOpen(callback: (id: string) => void): () => void;
      onFollowWake(callback: () => void): () => void;
      updateStatus(): Promise<AppUpdateStatus>;
      updateCheck(): Promise<AppUpdateStatus>;
      updateInstall(): Promise<AppUpdateStatus>;
      updateCancel(): Promise<AppUpdateStatus>;
      updateDismiss(): Promise<AppUpdateStatus>;
      updatePrepared(result: { nonce: string; ok: boolean; returnPath?: string; error?: string }): Promise<void>;
      updateRendererReady(options?: { legacySourcesReady: boolean }): Promise<void>;
      onUpdateStatus(callback: (status: AppUpdateStatus) => void): () => void;
      onUpdateOpen(callback: () => void): () => void;
      onUpdatePrepare(callback: (nonce: string) => Promise<void>): () => void;
      serverStatus(): Promise<LanServerStatus>;
      serverStart(options: LanServerOptions): Promise<LanServerStatus>;
      serverSave(options: LanServerOptions): Promise<LanServerStatus>;
      serverStop(): Promise<LanServerStatus>;
      librarySaveOpen(filename: string): Promise<string | null>;
      librarySaveWrite(id: string, data: Uint8Array): Promise<void>;
      librarySaveClose(id: string): Promise<void>;
      librarySaveAbort(id: string): Promise<void>;
      librarySaveReveal(id: string): Promise<void>;
      librarySaveForget(id: string): Promise<void>;
      saveOpen(filename: string): Promise<string | null>;
      saveWrite(id: string, data: Uint8Array): Promise<void>;
      saveClose(id: string): Promise<void>;
      saveAbort(id: string): Promise<void>;
    };
  }
}
