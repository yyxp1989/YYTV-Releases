import type { HSourceMetadataCheck, SourceCheckResult } from './types';

export const MAX_H_METADATA_SAMPLES = 3;
export type HMetadataFields = Record<keyof HSourceMetadataCheck['missing'], boolean>;

export function hasSourceSynopsis(synopsis?: string, title?: string): boolean {
  const text = synopsis?.trim();
  return !!text && text !== title?.trim() && !/^(?:[-—.。\s]+|暂无.*|未知|无简介|无|未提供|敬请期待|null|none|n\/a)$/i.test(text);
}

export function summarizeHMetadata(rows: HMetadataFields[]): HSourceMetadataCheck | undefined {
  if (!rows.length) return;
  const missing = { synopsis: 0, date: 0, duration: 0 };
  let incomplete = 0;
  for (const row of rows) {
    if (!row.synopsis) missing.synopsis++;
    if (!row.date) missing.date++;
    if (!row.duration) missing.duration++;
    if (!row.synopsis || !row.date || !row.duration) incomplete++;
  }
  return { samples: rows.length, incomplete, missing };
}

export function hasMissingHMetadata(result?: SourceCheckResult): boolean {
  const report = result?.hMetadata;
  return Boolean(report && report.incomplete * 2 > report.samples);
}

export function sourceCheckPassed(result?: SourceCheckResult): boolean {
  return result?.status === 'playable' && !hasMissingHMetadata(result);
}
