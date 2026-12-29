import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ApiError, CleanupHistoryDamage, type CleanupHistoryRecord, type CleanupHistoryRule } from '../api';
import { summarizeCleanupHistory } from '../cleanupHistory';
import { CleanupHistoryDialog, CleanupHistoryRow, HistoryFailure, RuleDetails } from './CleanupHistoryDialog';
import { CleanupHistoryInsights, HistoryTrend } from './CleanupHistoryInsights';

const date = (day: number) => new Date(2026, 3, day, 12).toISOString();

it('offers a reset only for recognized damage and does not display the fingerprint', () => {
  const render = (error: unknown) => renderToStaticMarkup(<HistoryFailure error={error} busy={false} lang="zh"
    reload={vi.fn()} onReset={vi.fn()} />);
  for (const error of [new Error('unsupported'), new ApiError('denied', 403), new ApiError('invalid', 422)]) {
    const html = render(error);
    expect(html).toContain('重新读取');
    expect(html).not.toContain('重置');
  }
  const fingerprint = 'b'.repeat(64);
  const damaged = render(new CleanupHistoryDamage(fingerprint));
  expect(damaged).toContain('重置损坏的历史');
  expect(damaged).not.toContain(fingerprint);
});
const sample = (day: number) => ({ recorded_at: date(day), root: 'C:\\', free_bytes: day * 100 });
const custom: CleanupHistoryRule = {
  id: null, name: { zh: 'private folder', en: 'private folder' },
  estimated_bytes: 600, deleted_bytes: 532, deleted_files: 3, skipped_files: 2, failed_files: 1,
  actions: {
    permanent_delete: { count: 1, bytes: 500 },
    recycle: { count: 1, bytes: 30 },
    remove_driver: { count: 1, bytes: 2 },
  },
};
const record: CleanupHistoryRecord = {
  ...custom, id: 'record-id', recorded_at: date(1), is_admin: false, disk: null, rules: [custom],
};

it('keeps the closed dialog unmounted and never prints private rule labels or IDs in collapsed rows', () => {
  expect(renderToStaticMarkup(<CleanupHistoryDialog lang="zh" open={false} onClose={vi.fn()} />)).toBe('');
  const row = renderToStaticMarkup(<CleanupHistoryRow record={record} lang="zh" onDelete={vi.fn()} disabled={false} />);
  expect(row).toContain('aria-expanded="false"');
  expect(row).toContain('自定义规则');
  expect(row).toContain('跳过 2 · 失败 1');
  expect(row).toContain('—');
  expect(row).not.toMatch(/private folder|record-id/);
});

it('keeps permanent deletion, recycling, drivers, and empty folders distinct in expanded rule details', () => {
  const html = renderToStaticMarkup(<RuleDetails rule={{ ...custom, directories: 4 }} lang="en" />);
  for (const label of ['Custom rule', 'Permanently deleted 1 · 500 B', 'Recycled 1 · 30 B',
    'Drivers removed 1 · 2 B', 'Empty folders removed 4', 'Skipped 2', 'Failed 1']) {
    expect(html).toContain(label);
  }
  expect(html).not.toContain('private folder');
  const foldersOnly = { ...custom, deleted_files: 0, skipped_files: 0, failed_files: 0, directories: 6, deleted_bytes: 0 };
  const row = renderToStaticMarkup(<CleanupHistoryRow record={{ ...record, ...foldersOnly, id: 'folders', rules: [foldersOnly] }}
    lang="zh" onDelete={vi.fn()} disabled={false} />);
  expect(row).toContain('移除 6 个空目录');
  expect(row).not.toContain('已处理 0 项');
});

it('charts real observations, preserves gaps and marks a single day as insufficient for a trend', () => {
  const chart = (days: number[]) => renderToStaticMarkup(<HistoryTrend trend={days.map(sample)} lang="zh" />);
  const html = chart([1, 2, 5]);
  expect(html.match(/class="ch-point"/g)).toHaveLength(3);
  expect(html.match(/stroke-width="2"/g)).toHaveLength(1);
  expect(html).toContain('left:25%');
  expect(html).toContain('500 B');
  expect(chart([1])).toContain('跨日扫描可查看趋势');
  expect(chart([])).not.toContain('0 B');
});

it('shows measurement coverage, separates net changes from processed bytes and explains missing growth', () => {
  const summary = summarizeCleanupHistory({
    enabled: true, samples: [], growth: [],
    records: [record, { ...record, id: 'measured', disk: { root: 'C:\\', before_bytes: 800, after_bytes: 777, delta_bytes: -23 } }],
  }, 7, new Date(date(5)));
  const html = renderToStaticMarkup(<CleanupHistoryInsights summary={summary} lang="zh" />);
  expect(html).toContain('实测 1/2 次');
  expect(html).toContain('−23 B');
  expect(html).toContain('暂无可比较的增长记录');
});

it('shows two complete growth comparisons per page in descending order', () => {
  const summary = summarizeCleanupHistory({
    enabled: true, samples: [], records: [],
    growth: [1, 2, 3].map((n) => ({
      id: String(n), name: { zh: '缓存' + n, en: 'Cache ' + n }, is_admin: false,
      cleaned_at: date(1), baseline_at: date(2), latest_at: date(3), baseline_bytes: 0, latest_bytes: n,
    })),
  }, 7, new Date(date(5)));
  const html = renderToStaticMarkup(<CleanupHistoryInsights summary={summary} lang="zh" />);
  expect(html).toContain('下一页缓存');
  expect(html).toContain('缓存3');
  expect(html).toContain('缓存2');
  expect(html).not.toContain('缓存1');
});
