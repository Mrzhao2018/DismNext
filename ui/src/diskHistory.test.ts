import { describe, expect, it } from 'vitest';
import type { DiskChange, DiskComparison, DiskHistoryItem } from './api';
import {
  changeDescription, changeLabel, comparisonWarnings, diskComparisonMarkdown,
  historyAbsolutePath, selectHistory, sortedChanges, trendSeries,
} from './diskHistory';

function scan(id: string, bytes: number, overrides: Partial<DiskHistoryItem> = {}): DiskHistoryItem {
  return {
    id, root_id: 'downloads', root_path: 'C:\\Downloads', recorded_at: '2026-01-10T08:00:00+08:00',
    total_bytes: bytes, total_files: 9, total_dirs: 2, unreadable: 0, is_admin: false, ...overrides,
  };
}

const newest = scan('n', 200);
const previous = scan('p', 150);
const oldest = scan('o', 120);
const elevated = scan('e', 1000, { is_admin: true, root_id: 'downloads-admin' });
const other = scan('d', 400, { root_id: 'documents', root_path: 'D:\\Documents' });
const records = [other, newest, elevated, previous, oldest];

describe('disk history selection', () => {
  it('defaults to the newest pair for the current path, ignoring unrelated and elevated records', () => {
    const selection = selectHistory(records, 'c:/DOWNLOADS/');
    expect(selection.groups.size).toBe(3);
    expect(selection.history).toEqual([newest, previous, oldest]);
    expect(selection.before).toBe(previous);
    expect(selection.after).toBe(newest);
  });

  it('prioritizes the requested scan and only accepts baselines earlier in the same group', () => {
    expect(selectHistory(records, other.root_path, 'n', 'o').before).toBe(oldest);
    const group = selectHistory(records, other.root_path, 'p', 'n');
    expect(group.after).toBe(previous);
    expect(group.earlier).toEqual([oldest]);
    expect(group.before).toBe(oldest);
    expect(selectHistory(records, '', 'n', 'e').before).toBe(previous);
    expect(selectHistory(records, '', 'e').before).toBeUndefined();
  });

  it('handles missing records, empty history and a single initial capture', () => {
    expect(selectHistory(records, 'C:/DOWNLOADS', 'deleted', 'gone').after).toBe(newest);
    expect(selectHistory(records, 'Z:/').after).toBe(other);
    expect(selectHistory([], '')).toMatchObject({ after: undefined, before: undefined, history: [] });
    expect(selectHistory([oldest], '')).toMatchObject({ after: oldest, before: undefined });
  });
});

const added: DiskChange = { path: 'Build', before_bytes: null, after_bytes: 15, rule_id: 'clean-042' };
const missing: DiskChange = { path: 'Old', before_bytes: 25, after_bytes: null, rule_id: null };
const grew: DiskChange = { path: 'Cache', before_bytes: 0, after_bytes: 50, rule_id: null };
const shrank: DiskChange = { path: 'Files', before_bytes: 5, after_bytes: 0, rule_id: null };

describe('disk history comparison', () => {
  it('sorts by growth or shrinkage without mutating the server response', () => {
    const rows = [shrank, added, missing, grew];
    expect(sortedChanges(rows)).toEqual([grew, added, shrank, missing]);
    expect(sortedChanges(rows, true)).toEqual([missing, shrank, added, grew]);
    expect(rows).toEqual([shrank, added, missing, grew]);
  });

  it('preserves measured zeros and distinguishes missing samples in both languages', () => {
    expect(changeLabel(0)).toBe('0 B');
    expect(changeDescription(grew, 'zh')).toBe('+50 B');
    expect(changeDescription(shrank, 'en')).toBe('−5 B');
    expect(changeDescription(added, 'zh')).toBe('本次出现');
    expect(changeDescription({ ...added, created_since: true }, 'zh')).toBe('期间创建');
    expect(changeDescription(missing, 'en')).toBe('Not seen now');
  });

  it('aligns trend samples to scan IDs, keeping gaps even if a record was removed', () => {
    const history = [newest, previous, oldest];
    expect(trendSeries(history).map((p) => p.bytes)).toEqual([120, 150, 200]);
    const points = [{ id: 'n', bytes: 0 }, { id: 'o', bytes: null }, { id: 'other', bytes: 1 }];
    expect(trendSeries(history, points)).toEqual([
      { item: oldest, bytes: null }, { item: previous, bytes: null }, { item: newest, bytes: 0 },
    ]);
    expect(history[0]).toBe(newest);
  });

  it('resolves local child paths for Explorer and never follows an absolute or parent path', () => {
    expect(historyAbsolutePath('C:\\', 'Cache/tmp')).toBe('C:\\Cache\\tmp');
    expect(historyAbsolutePath('D:/Docs', 'file.txt')).toBe('D:\\Docs\\file.txt');
    for (const path of ['../file', 'D:\\tmp', 'C:tmp', '\\tmp', 'folder\\..\\tmp', '', '\\\\host\\share']) {
      expect(historyAbsolutePath('C:\\base', path)).toBeNull();
    }
    expect(historyAbsolutePath('\\\\host\\share', 'file')).toBeNull();
  });
});

const data: DiskComparison = {
  before: { ...previous, unreadable: 2 }, after: newest,
  directory_changes: 2, directories: [missing, added],
  large_file_changes: 1, large_files: [{ ...added, path: 'install.zip', after_bytes: 100 * 1024 * 1024 }],
};

describe('Markdown report', () => {
  it('uses root totals instead of summing parent and child changes and discloses measurement limits', () => {
    const zh = diskComparisonMarkdown(data, 'zh');
    expect(zh).toContain('逻辑大小变化** +50 B');
    expect(zh).toContain('父目录已包含子目录');
    expect(zh).toContain('上次 2 项，本次 0 项');
    expect(zh).toContain('100 MiB');
    expect(zh).toContain('clean-042');
    const en = diskComparisonMarkdown(data, 'en');
    expect(en).toContain('Not seen now');
    expect(en).toContain('install.zip');
    expect(en).toContain('Newly listed files');
    expect(en).toContain('Unreadable entries');
    expect(en).not.toContain('300');
  });

  it('reports clipped counts and escapes names that could create Markdown rows or active content', () => {
    const unsafe = { ...added, path: 'a|b\r\n<img src=x> [link](path)' };
    const clipped = { ...data, directories: [unsafe], directory_changes: 900 };
    const report = diskComparisonMarkdown(clipped, 'en');
    expect(report).toContain('Folder changes (1/900)');
    expect(comparisonWarnings(clipped, 'en').join(' ')).toContain('300');
    expect(report).toContain('a&#124;b &lt;img src=x&gt;');
    expect(report).not.toContain('[link](path)');
    expect(report).not.toContain('<img');
  });
});
