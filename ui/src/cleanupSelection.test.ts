import { describe, expect, it, vi } from 'vitest';
import type { CleanupReview, RuleCleanOutcome } from './api';
import {
  calculateRecommendedBytes, calculateSelectedBytes, canSelectRule, createCleanupReviewGuard,
  isDeveloperCacheRule, measureSystemDiskChange, scopeSelection,
} from './cleanupSelection';

const summary = {
  cleanable_bytes: 210,
  overlaps: [{ rule_ids: ['a', 'b', 'c'], cleanable_bytes: 45 }],
};
const entries = ['a', 'b', 'c'].map((id) => ({ rule: { id, cleanable_bytes: 100 } }));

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

describe('developer cache cleanup', () => {
  const tool = {
    id: 'clean-071', source: 'developer-cache', level: 1, is_system_task: false,
    group: { zh: '开发者缓存', en: 'Developer Cache' }, cleanable_count: 3,
  };
  const ordinary = { ...tool, id: 'clean-042', level: 3, source: 'dismnext-core' };
  const rules = [{ rule: tool }, { rule: ordinary }];

  it('requires dedicated source, completed scan and at least one hit', () => {
    const entry = { rule: tool, scanned: true };
    expect(canSelectRule(entry, true, summary)).toBe(true);
    expect(canSelectRule(entry, true, null)).toBe(false);
    expect(canSelectRule({ ...entry, scanned: false }, true, summary)).toBe(false);
    expect(canSelectRule({ ...entry, rule: { ...tool, cleanable_count: 0 } }, true, summary)).toBe(false);
    expect(isDeveloperCacheRule({ ...tool, source: 'win11-modern' })).toBe(false);
    expect(canSelectRule({ ...entry, rule: ordinary }, true, summary)).toBe(false);
    expect(canSelectRule({ ...entry, rule: { ...tool, is_system_task: true } }, true, summary)).toBe(false);
    expect(canSelectRule({ rule: ordinary, scanned: false }, false, null)).toBe(true);
  });

  it('keeps normal choices separate, starts empty and resets developer choices after a rescan', () => {
    const general = new Set([ordinary.id, tool.id]);
    const manual = { ids: new Set([tool.id]), summary };
    expect(scopeSelection(false, rules, summary)).toEqual(new Set([ordinary.id]));
    expect(scopeSelection(true, rules, summary, general)).toEqual(new Set());
    expect(scopeSelection(true, rules, summary, general, manual)).toEqual(new Set([tool.id]));
    expect(scopeSelection(false, rules, summary, general, manual)).toEqual(general);
    expect(scopeSelection(true, rules, { ...summary }, general, manual)).toEqual(new Set());
    expect(scopeSelection(true, rules, null, general, manual)).toEqual(new Set());
    expect(scopeSelection(false, rules, summary, new Set(), manual)).toEqual(new Set());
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
