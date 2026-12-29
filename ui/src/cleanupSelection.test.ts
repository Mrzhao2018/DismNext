import { describe, expect, it, vi } from 'vitest';
import type { CleanupReview, RuleCleanOutcome } from './api';
import {
  calculateRecommendedBytes, calculateSelectedBytes, canSelectRule, createCleanupReviewGuard,
  ARCHIVE_RULE, measureSystemDiskChange, scopeForRule, scopeSelection, toggleCleanupRule,
} from './cleanupSelection';

const summary = {
  cleanable_bytes: 210,
  overlaps: [{ rule_ids: ['a', 'b', 'c'], cleanable_bytes: 45 }],
};
const entries = ['a', 'b', 'c'].map((id) => ({ rule: { id, cleanable_bytes: 100 } }));

it('keeps archive review separate from presets and invalidates the selection on rescan', async () => {
  const archive = { rule: { id: ARCHIVE_RULE, level: 3, is_system_task: false } };
  expect(scopeSelection('all', [archive], summary, {})).toEqual(new Set());
  const ids = toggleCleanupRule(new Set(['clean-088']), ARCHIVE_RULE);
  expect(ids).toEqual(new Set([ARCHIVE_RULE]));
  expect(toggleCleanupRule(ids, 'clean-088')).toEqual(new Set(['clean-088']));
  expect(scopeSelection('all', [archive], { ...summary }, { all: { ids, summary } })).toEqual(new Set());
  const submit = vi.fn();
  expect(await createCleanupReviewGuard(vi.fn()).request([ARCHIVE_RULE, 'a'], submit)).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

it('deducts shared bytes once for each additional selected rule', () => {
  expect(calculateSelectedBytes(entries.slice(0, 1), summary)).toBe(100);
  expect(calculateSelectedBytes(entries.slice(0, 2), summary)).toBe(155);
  expect(calculateSelectedBytes(entries, summary)).toBe(210);
});

it('distinguishes an empty selection from a pending scan', () => {
  expect(calculateSelectedBytes([], null)).toBe(0);
  expect(calculateSelectedBytes(entries, null)).toBeNull();
});

it('keeps all candidates, L3 recommendations and the current selection distinct', () => {
  const rules = [
    { rule: { id: 'a', cleanable_bytes: 100, level: 3, is_system_task: false } },
    { rule: { id: 'b', cleanable_bytes: 100, level: 3, is_system_task: false } },
    { rule: { id: 'c', cleanable_bytes: 100, level: 1, is_system_task: false } },
    { rule: { id: 'd', cleanable_bytes: 50, level: 3, is_system_task: true } },
  ];
  const batch = { ...summary, cleanable_bytes: 260 };
  expect(calculateSelectedBytes(rules, batch)).toBe(260);
  expect(calculateRecommendedBytes(rules, batch)).toBe(155);
  expect(calculateSelectedBytes(rules.slice(2, 3), batch)).toBe(100);
  expect(calculateRecommendedBytes(rules.slice(2), batch)).toBe(0);
  expect(calculateRecommendedBytes(rules, null)).toBeNull();
});

const disk = { root: 'C:\\', total_bytes: 1024, free_bytes: 100, used_bytes: 924 };

it.each([50, 0, -60])('preserves a signed free space change of %d bytes', (delta) => {
  const after = { ...disk, free_bytes: disk.free_bytes + delta, used_bytes: disk.used_bytes - delta };
  expect(measureSystemDiskChange(disk, after)).toEqual({
    root: disk.root, before: 100, after: after.free_bytes, delta,
  });
});

it('does not infer a free space change from missing or incompatible measurements', () => {
  expect(measureSystemDiskChange(null, disk)).toBeNull();
  expect(measureSystemDiskChange(disk, { ...disk, root: 'D:\\' })).toBeNull();
  expect(measureSystemDiskChange(disk, { ...disk, total_bytes: 2048 })).toBeNull();
  const unavailable = { ...disk, total_bytes: 0, free_bytes: 0, used_bytes: 0 };
  expect(measureSystemDiskChange(unavailable, unavailable)).toBeNull();
});

describe('scoped cleanup', () => {
  const tool = {
    id: 'clean-071', source: 'developer-cache', level: 1, is_system_task: false,
    group: { zh: '开发者缓存', en: 'Developer Cache' }, cleanable_count: 3,
  };
  const ordinary = { ...tool, id: 'clean-042', level: 3, source: 'dismnext-core' };
  const cache = { ...tool, id: 'cache', source: 'app-cache' };
  const installer = { ...cache, id: 'installer', source: 'app-installer' };
  const rules = [tool, ordinary, cache, installer].map((rule) => ({ rule }));

  it.each([
    ['clean-016', null], ['clean-060', null], ['clean-026', null], ['assembly', 'BuiltinAssemblyInventory'],
    ['legacy', 'BuiltinInstallerCleanup'], ['baseline', 'BuiltinInstallerBaseline'],
  ] as const)('keeps Installer inventory %s out of old selections, presets and manual scopes', (id, proc) => {
    // Even a stale catalog entry marked L3 and carrying candidates is read-only.
    const rule = { ...ordinary, source: 'app-installer', id, system_task_proc: proc, cleanable_bytes: 999 };
    const entry = { rule, scanned: true };
    const ids = new Set([rule.id]);
    expect(scopeForRule(rule)).toBe('all');
    expect(scopeSelection('all', [entry], null, {})).toEqual(new Set());
    expect(canSelectRule({ ...entry, scanned: false }, 'all', null)).toBe(false);
    for (const scope of ['all', 'developer', 'apps'] as const) {
      expect(canSelectRule(entry, scope, summary)).toBe(false);
      expect(scopeSelection(scope, [entry], summary, { [scope]: { ids, summary } })).toEqual(new Set());
    }
    expect(calculateRecommendedBytes([entry], summary)).toBe(0);
    expect(calculateSelectedBytes([entry, entries[0]], summary)).toBe(100);
  });

  it.each([
    ['developer', tool, 'apps'], ['apps', cache, 'developer'], ['apps', installer, 'developer'],
  ] as const)('requires a matching %s source, completed scan and a hit', (scope, rule, other) => {
    const entry = { rule, scanned: true };
    expect(scopeForRule(rule)).toBe(scope);
    expect(canSelectRule(entry, scope, summary)).toBe(true);
    expect(canSelectRule(entry, other, summary)).toBe(false);
    expect(canSelectRule(entry, scope, null)).toBe(false);
    expect(canSelectRule({ ...entry, scanned: false }, scope, summary)).toBe(false);
    expect(canSelectRule({ ...entry, rule: { ...rule, cleanable_count: 0 } }, scope, summary)).toBe(false);
    expect(canSelectRule({ ...entry, rule: ordinary }, scope, summary)).toBe(false);
    expect(canSelectRule({ ...entry, rule: { ...rule, is_system_task: true } }, scope, summary)).toBe(false);
    expect(canSelectRule({ rule, scanned: false }, 'all', null)).toBe(true);
    expect(canSelectRule({ rule: ordinary, scanned: false }, 'all', null)).toBe(true);
  });

  it('isolates three sets of choices and resets scanned selections when their scope is invalidated', () => {
    const selections = {
      all: { ids: new Set([ordinary.id, tool.id, installer.id]), summary },
      developer: { ids: new Set([tool.id]), summary },
      apps: { ids: new Set([cache.id]), summary },
    };
    expect(scopeSelection('all', rules, summary, {})).toEqual(new Set([ordinary.id]));
    expect(scopeSelection('all', rules, null, selections)).toEqual(selections.all.ids);
    expect(scopeSelection('all', rules, summary, { all: { ids: new Set(), summary } })).toEqual(new Set());
    for (const scope of ['developer', 'apps'] as const) {
      expect(scopeSelection(scope, rules, summary, { all: selections.all })).toEqual(new Set());
      expect(scopeSelection(scope, rules, summary, selections)).toEqual(selections[scope].ids);
      expect(scopeSelection(scope, rules, { ...summary }, selections)).toEqual(new Set());
      expect(scopeSelection(scope, rules, null, selections)).toEqual(new Set());
    }
  });
});

describe('cleanup review lifecycle', () => {
  function review(planId: string, ids: string[]): CleanupReview {
    return {
      plan_id: planId,
      report: {
        dry_run: true, total_deleted_bytes: 0, total_deleted_files: 0, total_skipped_files: 0,
        outcomes: ids.map((id) => ({ id } as RuleCleanOutcome)),
      },
    };
  }

  it('discards responses arriving after the scope or scan changed', async () => {
    const discard = vi.fn();
    const guard = createCleanupReviewGuard(discard);
    const pending = guard.request(['ordinary'], async (ids) => review('old', ids));
    guard.invalidate();
    expect(await pending).toBeUndefined();
    expect(discard).toHaveBeenCalledWith('old');
    expect(guard.consume('old')).toBe(false);
  });

  it('refuses a review containing any unselected or missing rule', async () => {
    const discard = vi.fn();
    const guard = createCleanupReviewGuard(discard);
    expect(await guard.request(['dev'], async () => review('mixed', ['ordinary', 'dev']))).toBeNull();
    expect(await guard.request(['dev', 'other'], async () => review('missing', ['dev']))).toBeNull();
    expect(discard.mock.calls).toEqual([['mixed'], ['missing']]);
    expect(guard.consume('mixed')).toBe(false);
  });

  it('blocks a mixed Installer batch before sending a review and revokes prior consent', async () => {
    const discard = vi.fn();
    const guard = createCleanupReviewGuard(discard);
    const submit = vi.fn(async (ids: string[]) => review('plan', ids));
    await guard.request(['ordinary'], submit);
    for (const id of ['clean-016', 'clean-060', 'clean-026']) {
      expect(await guard.request(['ordinary', id], submit)).toBeNull();
    }
    expect(submit).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledWith('plan');
    expect(guard.consume('plan')).toBe(false);
  });

  it('revokes a prepared plan on navigation and consumes the next one exactly once', async () => {
    const discard = vi.fn();
    const guard = createCleanupReviewGuard(discard);
    await guard.request(['ordinary'], async (ids) => review('old', ids));
    guard.invalidate();
    const result = await guard.request(['dev'], async (ids) => review('new', ids));
    expect(result?.plan_id).toBe('new');
    expect(guard.consume('old')).toBe(false);
    expect(guard.consume('new')).toBe(true);
    expect(guard.consume('new')).toBe(false);
    guard.invalidate();
    expect(discard.mock.calls).toEqual([['old']]);
  });
});
