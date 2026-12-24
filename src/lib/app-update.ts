export type UpdatePhase = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'verifying' | 'preparing' | 'installing' | 'updated' | 'error';
export interface AppUpdateStatus {
  currentVersion: string;
  phase: UpdatePhase;
  version?: string;
  noteGroups?: { version: string; date?: string; lines: string[] }[];
  message?: string;
  checkConnectionError?: string;
  downloaded: number;
  total: number;
  prompt: boolean;
  checkedAt?: number;
  releaseUrl?: string;
  backup?: string;
}

const savers = new Set<() => Promise<void>>();
export function registerUpdateSaver(save: () => Promise<void>): () => void {
  savers.add(save); return () => { savers.delete(save); };
}
export async function saveBeforeUpdate(): Promise<void> {
  for (const video of document.querySelectorAll('video')) video.pause();
  await Promise.all([...savers].map(save => save()));
}
