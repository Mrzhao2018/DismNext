import type { CleanupReview, CleanupScanResult, CleanupScanSummary, CleanupScope, DiskStats } from './api';

type Recommendation = Pick<CleanupScanResult, 'level' | 'is_system_task'>;
type Candidate = Pick<CleanupScanResult, 'id' | 'cleanable_bytes'>;
type CacheRule = Pick<CleanupScanResult, 'source' | 'is_system_task'>;

export function scopeForRule(rule: CacheRule): CleanupScope {
  if (rule.is_system_task) return 'all';
  switch (rule.source) {
    case 'developer-cache': return 'developer';
    case 'app-cache':
    case 'app-installer': return 'apps';
    default: return 'all';
  }
}

export function canSelectRule(
  entry: { scanned: boolean; rule: CacheRule & Pick<CleanupScanResult, 'cleanable_count'> },
  scope: CleanupScope,
  summary: CleanupScanSummary | null
) {
  if (scope === 'all') return !entry.rule.is_system_task;
  return summary !== null && entry.scanned && entry.rule.cleanable_count > 0 && scopeForRule(entry.rule) === scope;
}

export type CleanupSelections = Partial<Record<CleanupScope, {
  ids: Set<string>;
  summary: CleanupScanSummary | null;
}>>;

export function scopeSelection(
  scope: CleanupScope,
  entries: readonly { rule: Recommendation & { id: string } }[],
  summary: CleanupScanSummary | null,
  selections: CleanupSelections
): Set<string> {
  const selection = selections[scope];
  if (scope !== 'all') {
    // The same rules may have very different targets after the next scan.
    return summary && selection?.summary === summary ? selection.ids : new Set<string>();
  }
  return selection?.ids ?? new Set(entries.filter(({ rule }) => isRecommendedRule(rule)).map(({ rule }) => rule.id));
}

// A response that arrives after a scope change must be discarded server-side too.
export function createCleanupReviewGuard(discard: (planId: string) => void) {
  let pending: { planId?: string } | undefined;
  function invalidate() {
    if (pending?.planId) discard(pending.planId);
    pending = undefined;
  }
  return {
    invalidate,
    async request(ids: string[], review: (ids: string[]) => Promise<CleanupReview>) {
      invalidate();
      const current: { planId?: string } = {};
      pending = current;
      const result = await review(ids);
      const { plan_id: planId, report } = result;
      if (current !== pending) {
        if (planId) discard(planId);
        return undefined;
      }
      const reviewed = new Set(report.outcomes.map((row) => row.id));
      if (!planId || reviewed.size !== ids.length || !ids.every((id) => reviewed.has(id))) {
        if (planId) discard(planId);
        return null;
      }
      current.planId = planId;
      return result;
    },
    consume(planId: string) {
      if (pending?.planId !== planId) return false;
      pending = undefined;
      return true;
    },
  };
}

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
