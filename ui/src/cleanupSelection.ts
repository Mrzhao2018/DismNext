import type { CleanupReview, CleanupScanResult, CleanupScanSummary, CleanupScope, DiskStats } from './api';

type RuleIdentity = Pick<CleanupScanResult, 'id'> & Partial<Pick<CleanupScanResult, 'system_task_proc'>>;
type Recommendation = RuleIdentity & Pick<CleanupScanResult, 'level' | 'is_system_task'>;
type Candidate = RuleIdentity & Pick<CleanupScanResult, 'cleanable_bytes'>;
type CacheRule = RuleIdentity & Pick<CleanupScanResult, 'source' | 'is_system_task'>;

export const ARCHIVE_RULE = 'clean-092';

export function toggleCleanupRule(ids: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(ids);
  if (next.delete(id)) return next;
  if (id === ARCHIVE_RULE) return new Set([id]);
  next.delete(ARCHIVE_RULE);
  return next.add(id);
}

// Catalog rows can arrive before scanning has populated the built-in procedure.
export function isReadOnlyRule(rule: RuleIdentity): boolean {
  return rule.id === 'clean-016' || rule.id === 'clean-060'
    || rule.id === 'clean-026' || rule.system_task_proc === 'BuiltinAssemblyInventory'
    || rule.system_task_proc === 'BuiltinInstallerCleanup' || rule.system_task_proc === 'BuiltinInstallerBaseline';
}

export function isCleanupRule(rule: RuleIdentity & Pick<CleanupScanResult, 'is_system_task'>): boolean {
  return !rule.is_system_task && !isReadOnlyRule(rule);
}

export function scopeForRule(rule: CacheRule): CleanupScope {
  if (!isCleanupRule(rule)) return 'all';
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
  if (!isCleanupRule(entry.rule)) return false;
  if (scope === 'all') return true;
  return summary !== null && entry.scanned && entry.rule.cleanable_count > 0 && scopeForRule(entry.rule) === scope;
}

export type CleanupSelections = Partial<Record<CleanupScope, {
  ids: Set<string>;
  summary: CleanupScanSummary | null;
}>>;

export function scopeSelection(
  scope: CleanupScope,
  entries: readonly { rule: Recommendation }[],
  summary: CleanupScanSummary | null,
  selections: CleanupSelections
): Set<string> {
  const selection = selections[scope];
  // The same rules may have very different targets after the next scan.
  if (scope !== 'all' && (!summary || selection?.summary !== summary)) return new Set<string>();
  if (selection?.ids.has(ARCHIVE_RULE) && (selection.summary !== summary || selection.ids.size > 1)) return new Set();
  return new Set(entries.filter(({ rule }) => selection
    ? isCleanupRule(rule) && selection.ids.has(rule.id)
    : isRecommendedRule(rule)).map(({ rule }) => rule.id));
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
      if (ids.includes(ARCHIVE_RULE) && ids.length !== 1) return null;
      if (ids.some((id) => isReadOnlyRule({ id }))) return null;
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
  return rule.id !== ARCHIVE_RULE && rule.level === 3 && isCleanupRule(rule);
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
  const candidates = entries.filter(({ rule }) => !isReadOnlyRule(rule));
  if (candidates.length === 0) return 0;
  if (!summary) return null;
  const selected = new Set(candidates.map(({ rule }) => rule.id));
  let bytes = candidates.reduce((total, { rule }) => total + rule.cleanable_bytes, 0);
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
