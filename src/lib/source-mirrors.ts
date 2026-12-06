import { titleIdentity } from './catalog';
import { sourceCheckPassed } from './source-check-quality';
import { sourceCheckFingerprint } from './source-policy';
import type { SourceCheckRecord, SourceCheckTarget, SourceConfig } from './types';

type CheckedSource = SourceCheckTarget & { key: string; enabled?: boolean };

function matchingReport(source: CheckedSource, reports: Record<string, SourceCheckRecord>) {
  const report = reports[source.key];
  return report?.fingerprint === sourceCheckFingerprint(source) ? report : undefined;
}

export function findSourceMirrors(
  candidates: CheckedSource[], reports: Record<string, SourceCheckRecord>,
  installed: SourceConfig[] = [], installedReports: Record<string, SourceCheckRecord> = {},
) {
  const primary = new Map<string, string>();
  const mirrors = new Map<string, string>();
  const groupKey = (source: CheckedSource, report?: SourceCheckRecord) => report?.catalogFingerprint
    && JSON.stringify([source.scope, source.isAdult === true, report.catalogFingerprint]);
  for (const source of installed) {
    const key = groupKey(source, matchingReport(source, installedReports));
    if (key && !primary.has(key)) primary.set(key, source.name);
  }
  // A newly checked but unplayable or disabled row can never displace a playable candidate.
  for (const source of candidates) {
    const report = matchingReport(source, reports);
    const key = groupKey(source, report);
    if (!key || source.enabled === false || !sourceCheckPassed(report)) continue;
    const existing = primary.get(key);
    if (existing) mirrors.set(source.key, existing);
    else primary.set(key, source.name);
  }
  return mirrors;
}

export function installedSourcesToRecheck(
  incoming: SourceCheckRecord[], installed: SourceConfig[], reports: Record<string, SourceCheckRecord>,
) {
  const samples = new Set(incoming.filter(report => !!report.catalogFingerprint)
    .flatMap(report => report.catalogSamples?.map(sample => titleIdentity(sample.title)) ?? []).filter(Boolean));
  if (samples.size < 2) return [];
  return installed.flatMap(source => {
    const report = matchingReport(source, reports);
    if (!report?.catalogSamples?.length || report.catalogFingerprint) return [];
    const overlap = new Set(report.catalogSamples.map(sample => titleIdentity(sample.title)).filter(title => samples.has(title))).size;
    return overlap >= 2 ? [{ source, overlap }] : [];
  }).sort((a, b) => b.overlap - a.overlap).slice(0, 4).map(({ source }) => source);
}
