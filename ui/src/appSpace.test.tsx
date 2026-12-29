import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AppSpaceApp, AppSpaceReport, CleanupHistory, CleanupRuleEntry } from './api';
import { appActivity, categoryBytes, exclusiveTotal, rankApps, relatedRules, size, spaceBreakdown } from './appSpace';
import { summarizeCleanupHistory } from './cleanupHistory';
import { AppSpaceDetails } from './views/AppSpaceView';

const codex: AppSpaceApp = {
  id: 'codex', cross_category_bytes: 0, name: 'Codex', partial: false, allocated_bytes: 100, exclusive_bytes: 70, shared_bytes: 30,
  rule_ids: ['clean-088', 'clean-100', 'clean-092', 'clean-100', 'other'],
  locations: [
    { category: 'cache', allocated_bytes: 12, partial: false, path: 'C:\\mock\\cache' },
    { category: 'cache', allocated_bytes: 8, partial: false, path: 'C:\\mock\\tmp' },
    { category: 'protected', allocated_bytes: 50, partial: false, path: 'C:\\mock\\sessions' },
  ],
};
const code: AppSpaceApp = {
  ...codex, id: 'vscode', name: 'Visual Studio Code', rule_ids: ['clean-010'], exclusive_bytes: 50, allocated_bytes: 80,
  locations: [{ category: 'cache', allocated_bytes: 50, partial: false, path: 'C:\\mock\\Code\\Cache' }],
};
const report: AppSpaceReport = {
  apps: [code, codex], allocated_bytes: 150, shared_bytes: 30, hard_link_aliases: 1, file_count: 5, partial: false,
};
const name = { zh: '网页缓存', en: 'Web cache' };
const entry = (id: string, source = 'builtin'): CleanupRuleEntry => ({
  scanned: false, rule: {
    id, source, name, description: name, group: name, warning: null, level: 1, applicable: true, is_system_task: false,
    system_task_proc: null, system_task_hint: null, preview_files: [], cleanable_bytes: 0, cleanable_count: 0,
    skipped_locked_bytes: 0, skipped_locked_count: 0, skipped_protected_bytes: 0, skipped_protected_count: 0,
  },
});

describe('app storage', () => {
  it('counts shared space once globally and separately from the exclusive categories', () => {
    expect(exclusiveTotal(report)).toBe(120);
    expect(exclusiveTotal({ ...report, shared_bytes: null })).toBeNull();
    expect(spaceBreakdown(codex).map(({ kind, bytes }) => [kind, bytes]))
      .toEqual([['protected', 50], ['shared', 30], ['cache', 20]]);
    expect(categoryBytes(codex, 'update')).toBe(0);
    const mixed = { ...codex, cross_category_bytes: 5, exclusive_bytes: 75, allocated_bytes: 105 };
    expect(spaceBreakdown(mixed).reduce((sum, row) => sum + (row.bytes ?? 0), 0)).toBe(105);
    expect(categoryBytes(mixed, 'cache')).toBe(20);
    expect(categoryBytes(mixed, 'cross')).toBe(5);
  });

  it('keeps unknowns behind measured zero and preserves the input order', () => {
    const missing = { ...codex, id: 'edge', partial: true, exclusive_bytes: null, locations: [] };
    const empty = { ...code, exclusive_bytes: 0, locations: [] };
    expect(size(categoryBytes(missing, 'cache'))).toBe('—');
    expect(categoryBytes({ ...missing, locations: [{ ...code.locations[0], allocated_bytes: null }] }, 'cache')).toBeNull();
    for (const mode of ['exclusive', 'cache'] as const) {
      expect(rankApps([missing, empty], '', mode, 'zh')).toEqual([empty, missing]);
    }
    expect(rankApps(report.apps, '', 'exclusive', 'zh')).toEqual([codex, code]);
    expect(rankApps(report.apps, '', 'cache', 'zh')).toEqual([code, codex]);
    expect(report.apps[0]).toBe(code);
  });

  it('matches product aliases in both languages and supports compound queries', () => {
    const chat = { ...codex, id: 'wechat', name: 'WeChat & WeCom' };
    expect(rankApps([chat], '企业微信', 'name', 'en')).toEqual([chat]);
    expect(rankApps([chat], 'wecom', 'name', 'zh')).toEqual([chat]);
    expect(rankApps(report.apps, ' visual  VS ', 'name', 'zh')).toEqual([code]);
    expect(rankApps(report.apps, 'unknown', 'name', 'en')).toEqual([]);
  });

  it('counts a mixed cleanup once and scopes growth to the related rules in the last 30 days', () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const at = (days: number) => new Date(now.getTime() - days * 86400000).toISOString();
    const totals = { estimated_bytes: 10, deleted_bytes: 10, deleted_files: 1, skipped_files: 0, failed_files: 0 };
    const rule = (id: string) => ({ ...totals, id, name, actions: {
      permanent_delete: { count: 1, bytes: 10 }, recycle: { count: 0, bytes: 0 }, remove_driver: { count: 0, bytes: 0 },
    } });
    const run = { ...totals, id: 'mock', is_admin: false, recorded_at: at(5), disk: null, rules: [rule('clean-100')] };
    const history: CleanupHistory = {
      enabled: true, samples: [],
      records: [run, { ...run, recorded_at: at(40) }, { ...run, rules: [rule('clean-092')] },
        { ...run, rules: [{ ...rule('clean-088'), deleted_files: 0 }] },
        { ...run, recorded_at: at(3), rules: [rule('clean-100'), rule('clean-088')] }],
      growth: ['clean-100', 'clean-092', 'clean-010'].map((id) => ({
        id, name, cleaned_at: at(3), is_admin: false, baseline_at: at(2), latest_at: at(1),
        baseline_bytes: 10, latest_bytes: 14, latest_cleanable_bytes: 0,
      })),
    };
    const stats = appActivity(codex, summarizeCleanupHistory(history, 30, now));
    expect(stats.count).toBe(2);
    expect(stats.latest).toBe(at(3));
    expect(stats.growth).toMatchObject([{ id: 'clean-100', delta: 4 }]);
  });

  it('only offers built-in previews, excluding archives and immediate cleanup', () => {
    expect(relatedRules(codex)).toEqual(['clean-088', 'clean-100']);
    const html = renderToStaticMarkup(<AppSpaceDetails app={{ ...codex, partial: true }} history={null} lang="zh"
      rules={[entry('clean-100'), entry('clean-088', 'custom'), entry('clean-092')]}
      onOpenRule={vi.fn()} onManage={vi.fn()} onHistory={vi.fn()} />);
    expect(html.match(/预览规则/g)).toHaveLength(1);
    expect(html).toContain('部分位置无法完整测量');
    expect(html).toContain('暂时无法读取历史');
    expect(html).toContain('多版本管理');
    expect(html).not.toMatch(/执行清理|立即清理|checkbox/);
  });
});
