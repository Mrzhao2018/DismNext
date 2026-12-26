import { expect, it } from 'vitest';
import { calculateRecommendedBytes, calculateSelectedBytes, measureSystemDiskChange } from './cleanupSelection';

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
