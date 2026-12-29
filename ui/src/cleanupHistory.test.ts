import { describe, expect, it, vi } from 'vitest';
import type { CacheGrowth, CleanupHistory, CleanupHistoryRecord, CleanupHistoryRule } from './api';
import { cleanupDelta, cleanupHistoryReport, cleanupTime, downloadCleanupHistory, summarizeCleanupHistory } from './cleanupHistory';

// Construct dates in the runner's time zone. January 4's 7-day window begins December 29.
const now = new Date(2026, 0, 4, 20);
const date = (day: number, hour = 0) => new Date(2026, 0, day, hour).toISOString();
const name = { zh: '网页缓存', en: 'Web cache' };
const rule: CleanupHistoryRule = {
  id: 'clean-100', name, estimated_bytes: 800, deleted_bytes: 620, deleted_files: 4,
  skipped_files: 2, failed_files: 1,
  actions: {
    permanent_delete: { count: 2, bytes: 400 }, recycle: { count: 1, bytes: 150 },
    remove_driver: { count: 1, bytes: 70 },
  },
};
const receipt: CleanupHistoryRecord = {
  id: 'opaque-receipt-id', recorded_at: date(4), is_admin: true, rules: [rule],
  estimated_bytes: 800, deleted_bytes: 620, deleted_files: 4, skipped_files: 2, failed_files: 1,
  disk: { root: 'C:\\', before_bytes: 180, after_bytes: 80, delta_bytes: -100 },
};
const growth: CacheGrowth = {
  id: 'clean-100', name, is_admin: true, cleaned_at: date(1), baseline_at: date(2),
  baseline_bytes: 20, latest_at: date(3), latest_bytes: 30,
};
const sample = (day: number, hour: number, free_bytes: number, root = 'C:\\') => ({
  recorded_at: date(day, hour), free_bytes, root,
});
const history: CleanupHistory = { enabled: true, records: [receipt], samples: [], growth: [growth] };

describe('cleanup history analytics', () => {
  it('does not report growth just because more of the same data reached the age limit', () => {
    const ageOnly = { ...growth, latest_bytes: 20, baseline_cleanable_bytes: 0, latest_cleanable_bytes: 20 };
    expect(summarizeCleanupHistory({ ...history, growth: [ageOnly] }, 7, now).growth).toEqual([]);
    const changed = { ...ageOnly, latest_bytes: 24, latest_cleanable_bytes: 13 };
    const stats = summarizeCleanupHistory({ ...history, growth: [changed] }, 7, now);
    expect(stats.growth[0].delta).toBe(4);
    expect(cleanupHistoryReport(stats, 'zh', 'md')).toContain('13 B');
  });

  it('uses local calendar days across year boundaries, excludes future rows and preserves input order', () => {
    const rows = [-3, -2, -26, -25, 4, 5].map((day) => ({ ...receipt, recorded_at: date(day) }));
    const summary = { ...history, records: [...rows, { ...receipt, recorded_at: 'invalid' }] };
    const dates = (days: 7 | 30 | 'all') => summarizeCleanupHistory(summary, days, now).records.map((r) => r.recorded_at);
    expect(dates(7)).toEqual([date(4), date(-2)]);
    expect(dates(30)).toEqual([date(4), date(-2), date(-3), date(-25)]);
    expect(dates('all')).toEqual([...dates(30), date(-26)]);
    expect(summary.records[0].recorded_at).toBe(date(-3));
    expect(cleanupTime('invalid', 'zh')).toBe('—');
  });

  it('keeps real disk deltas separate from estimates and processed bytes, counting zero as measured', () => {
    const records = [
      receipt, { ...receipt, disk: null },
      { ...receipt, disk: { ...receipt.disk!, after_bytes: 180, delta_bytes: 0 } },
      { ...receipt, disk: { ...receipt.disk!, after_bytes: 194, delta_bytes: 14 } },
    ];
    const { totals } = summarizeCleanupHistory({ ...history, records }, 7, now);
    expect(totals).toEqual({
      count: 4, estimatedBytes: 3200, deletedBytes: 2480, deletedFiles: 16,
      skippedFiles: 8, failedFiles: 4, measuredCount: 3, diskDelta: -86,
    });
    expect(cleanupDelta(totals.diskDelta)).toBe('−86 B');
    expect(cleanupDelta(0)).toBe('0 B');
    expect(cleanupDelta(10)).toBe('+10 B');
    expect(cleanupDelta(null)).toBe('—');
  });

  it('never substitutes zero for a missing measurement or extrapolates between sparse measurements', () => {
    const records = [{ ...receipt, disk: null }, { ...receipt, disk: { ...receipt.disk!, delta_bytes: 11 } }];
    const samples = [sample(4, 15, 0), sample(4, 9, 120), sample(1, 4, 200), sample(2, 1, -1), sample(-26, 8, 80)];
    const summary = summarizeCleanupHistory({ ...history, records, samples }, 'all', now);
    expect(summary.totals.diskDelta).toBeNull();
    expect(summary.totals.measuredCount).toBe(0);
    expect(summary.trend).toEqual([samples[2], samples[0]]);
    expect(summarizeCleanupHistory(history, 7, now).trend).toHaveLength(0);
  });

  it('keeps the latest reading of the same local day regardless of timestamp offsets', () => {
    const samples = [
      { ...sample(0, 0, 23), recorded_at: '2026-01-02T10:00:00+01:00' },
      { ...sample(0, 0, 21), recorded_at: '2026-01-02T04:30:00-05:00' },
    ];
    // The two readings are 30 minutes apart. Make the expectation timezone-independent.
    const day = (iso: string) => new Date(iso).toDateString();
    const sameDay = day(samples[0].recorded_at) === day(samples[1].recorded_at);
    expect(summarizeCleanupHistory({ ...history, samples }, 7, now).trend).toEqual(sameDay ? [samples[1]] : samples);
  });

  it('does not mix drive letters or expose unexpected paths as a drive label', () => {
    const samples = [sample(3, 9, 3), sample(4, 15, 12, 'd:\\'), sample(4, 19, 20, 'D:\\sensitive')];
    const summary = summarizeCleanupHistory({ ...history, samples }, 'all', now);
    expect(summary.diskRoot).toBe('D:\\');
    expect(summary.totals.diskDelta).toBeNull();
    expect(summary.trend).toEqual([samples[1]]);
    expect(summary.totals.deletedBytes).toBe(620);
  });

  it('ranks only positive, ordered comparisons after a cleanup inside the selected range', () => {
    const candidates = [
      growth, { ...growth, is_admin: false, baseline_bytes: 0 },
      { ...growth, latest_bytes: 19 }, { ...growth, latest_bytes: 20 },
      { ...growth, latest_at: date(2) }, { ...growth, cleaned_at: date(-3) },
      { ...growth, cleaned_at: date(3) }, { ...growth, latest_at: date(5) },
    ];
    const summary = summarizeCleanupHistory({ ...history, growth: candidates }, 7, now);
    expect(summary.growth.map((row) => [row.is_admin, row.delta])).toEqual([[false, 30], [true, 10]]);
  });
});

describe('cleanup history exports', () => {
  const summary = summarizeCleanupHistory({ ...history, samples: [sample(2, 10, 70)] }, 7, now);

  it('exports per-action and rule details, actual samples and observed growth in both languages', () => {
    const md = cleanupHistoryReport(summary, 'zh', 'md');
    expect(md).toContain('最近 7 天');
    expect(md).not.toContain('30 天');
    expect(md).toContain('网页缓存');
    expect(md).toContain('180 B → 80 B (−100 B)');
    expect(md).toContain('2 · 400 B | 1 · 150 B | 1 · 70 B');
    expect(md).toContain('+10 B');
    expect(md).toContain('回收站里的文件仍占用空间');
    const html = cleanupHistoryReport(summary, 'en', 'html');
    expect(html).toContain('Web cache');
    expect(html).toContain('Drivers removed');
    expect(html).toContain('Cache regrowth');
    expect(html).toContain('70 B');
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain('网页缓存');
  });

  it('includes empty folders separately from processed files only on applicable receipts', () => {
    const records = [{ ...receipt, rules: [{ ...rule, directories: 9 }, rule] }];
    const view = summarizeCleanupHistory({ ...history, records }, 7, now);
    expect(view.totals.deletedFiles).toBe(receipt.deleted_files);
    const md = cleanupHistoryReport(view, 'zh', 'md');
    expect(md).toContain('另移除空目录');
    expect(md).toContain('9 | 2 | 1 |');
    expect(md).toContain('0 | 2 | 1 |');
    expect(cleanupHistoryReport(view, 'en', 'html')).toContain('Empty folders removed');
    expect(cleanupHistoryReport(summary, 'en', 'html')).not.toContain('Empty folders removed');
  });

  it('omits custom names, paths and receipt IDs, escaping embedded text in tables', () => {
    const malicious = 'A|B\r\n<img src=x> [link](url)';
    const custom = { ...rule, id: null, name: { en: 'C:\\secret', zh: 'C:\\secret' } };
    const rows = [{ ...receipt, rules: [custom, { ...rule, name: { en: malicious, zh: malicious } }] }];
    const view = summarizeCleanupHistory({ ...history, records: rows }, 30, now);
    const md = cleanupHistoryReport(view, 'zh', 'md');
    const html = cleanupHistoryReport(view, 'en', 'html');
    expect(md).toContain('A&#124;B &lt;img');
    expect(md).not.toContain('[link](url)');
    expect(html).toContain('Custom or external rule');
    for (const report of [md, html]) {
      expect(report).not.toContain('<img');
      expect(report).not.toContain('secret');
      expect(report).not.toContain(receipt.id);
    }
  });

  it('saves a local UTF-8 blob with a safe filename and revokes its object URL', async () => {
    const anchor = { click: vi.fn(), download: '', href: '' };
    const create = vi.fn<(blob: Blob) => string>().mockReturnValue('blob:receipt');
    const revoke = vi.fn();
    vi.stubGlobal('document', { createElement: () => anchor });
    vi.stubGlobal('window', { setTimeout: (fn: () => void) => fn() });
    vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke });
    try {
      downloadCleanupHistory(summary, 'zh', 'html');
      expect(anchor.click).toHaveBeenCalledOnce();
      expect(anchor.download).toMatch(/^dismnext-cleanup-[0-9-]+Z\.html$/);
      expect(create.mock.calls[0][0].type).toBe('text/html;charset=utf-8');
      expect(await create.mock.calls[0][0].text()).toContain('清理历史与效果');
      expect(revoke).toHaveBeenCalledWith('blob:receipt');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
