import { expect, it } from 'vitest';
import type { RestoreEntry } from './api';
import { describeState, reviewSummary } from './snapshotReview';

const entry = (status: RestoreEntry['status']): RestoreEntry => ({
  key: 'HKCU', value_name: 'test', sam: 0, previous: { kind: 'missing' },
  applied: null, current: { kind: 'value', display: 'REG_DWORD 1', digest: 'a' }, status,
});

it('blocks conflicting batches even after explicit legacy consent', () => {
  const entries = [entry('ready'), entry('unverified'), entry('unchanged')];
  expect(reviewSummary(entries, false).canRestore).toBe(false);
  expect(reviewSummary(entries, true)).toMatchObject({ canRestore: true, changes: 2 });
  expect(reviewSummary([...entries, entry('conflict')], true).canRestore).toBe(false);
  expect(reviewSummary([entry('unchanged')], true).canRestore).toBe(false);
});

it('distinguishes missing keys from missing post-write information', () => {
  expect(describeState(null, 'zh')).toBe('未记录');
  expect(describeState({ kind: 'missing' }, 'zh')).toBe('不存在');
  expect(describeState({ kind: 'tree', values: 2, subkeys: 1, digest: '123456789' }, 'en'))
    .toContain('#12345678');
});
