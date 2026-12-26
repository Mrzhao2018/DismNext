import type { CleanupScanResult, CleanupScanSummary, DiskStats } from './api';

type Recommendation = Pick<CleanupScanResult, 'level' | 'is_system_task'>;
type Candidate = Pick<CleanupScanResult, 'id' | 'cleanable_bytes'>;

export function isRecommendedRule(rule: Recommendation): boolean {
  return rule.level === 3 && !rule.is_system_task;
}

export function calculateRecommendedBytes(
  entries: readonly { rule: Candidate & Recommendation }[],
  summary: CleanupScanSummary | null
): number | null {
  if (!summary) return null;
  return calculateSelectedBytes(entries.filter(({ rule }) => isRecommendedRule(rule)), summary);
}

export function calculateSelectedBytes(
  entries: readonly { rule: Candidate }[],
  summary: CleanupScanSummary | null
): number | null {
  if (entries.length === 0) return 0;
  if (!summary) return null;
  const selected = new Set(entries.map(({ rule }) => rule.id));
  let bytes = entries.reduce((total, { rule }) => total + rule.cleanable_bytes, 0);
  for (const overlap of summary.overlaps) {
    const count = overlap.rule_ids.filter((id) => selected.has(id)).length;
    if (count > 1) bytes -= (count - 1) * overlap.cleanable_bytes;
  }
  return bytes;
}

export function measureSystemDiskChange(before: DiskStats | null, after: DiskStats) {
  // A failed GetDiskFreeSpaceExW query returns a zero-capacity disk.
  if (!before || before.total_bytes <= 0 || before.total_bytes !== after.total_bytes
    || before.root.toUpperCase() !== after.root.toUpperCase()) return null;
  return {
    root: after.root,
    before: before.free_bytes,
    after: after.free_bytes,
    delta: after.free_bytes - before.free_bytes,
  };
}
