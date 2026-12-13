export type ProfileCleanupGroup = 'runtime' | 'browser' | 'duplicates' | 'legacyBackups' | 'legacyHghub';
export type ProfileCleanupItem = { id: ProfileCleanupGroup; count: number; bytes: number };
export type ProfileCleanupResult = { at: number; count: number; bytes: number; skipped: number; error?: string };
