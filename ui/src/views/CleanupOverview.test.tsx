import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { CleanupExecutionReport, CleanupRuleEntry, RuleCleanOutcome } from '../api';
import { CleanupDetails } from './CleanupDetails';
import { CleanupOverview } from './CleanupOverview';
import { InstallerCacheDetails } from './InstallerCacheDetails';

function entry(id: string, level: number, bytes: number, system = false): CleanupRuleEntry {
  const text = { zh: id, en: id };
  return { scanned: true, rule: {
    id, name: text, description: text, group: text, warning: null, level, source: 'test', applicable: true,
    is_system_task: system, system_task_proc: null, system_task_hint: null,
    cleanable_bytes: bytes, cleanable_count: bytes ? 1 : 0, skipped_locked_bytes: 0, skipped_locked_count: 0,
    skipped_protected_bytes: 0, skipped_protected_count: 0, preview_files: [],
  } };
}

it('keeps presets distinct from system tasks, counts shared bytes once and marks the current selection', () => {
  const entries = [entry('a', 3, 10), entry('b', 2, 30), entry('c', 1, 20), entry('task', 3, 0, true)];
  const summary = { cleanable_bytes: 55, overlaps: [{ rule_ids: ['a', 'b'], cleanable_bytes: 5 }] };
  const html = renderToStaticMarkup(<CleanupOverview entries={entries} summary={summary} selected={entries.slice(0, 1)}
    scope="all" lang="zh" recommendedBytes={10} visible busy={false} onPreset={vi.fn()} />);
  expect(html).toContain('55 B');
  expect(html).toContain('35 B');
  expect(html).toContain('10 B');
  expect(html).toContain('另有 1 项系统任务');
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
});

it('keeps manual scopes free of selection presets and stale candidate sizes', () => {
  for (const scope of ['developer', 'apps'] as const) {
    const html = renderToStaticMarkup(<CleanupOverview entries={[entry('test', 1, 98)]} summary={null}
      selected={[]} scope={scope} lang="en" recommendedBytes={null} visible busy={false} onPreset={vi.fn()} />);
    expect(html).not.toContain('98 B');
    expect(html).not.toContain('aria-pressed');
    expect(html).toContain('Scan this scope');
    expect(html).toContain('7 days');
  }
});

it('distinguishes read-only inventories from cleanup presets and runnable system tasks', () => {
  const entries = [entry('a', 3, 1), entry('clean-016', 3, 771), entry('clean-060', 0, 0, true)];
  const html = renderToStaticMarkup(<CleanupOverview entries={entries} summary={{ cleanable_bytes: 1, overlaps: [] }}
    selected={entries.slice(0, 1)} scope="all" lang="zh" recommendedBytes={1} visible busy={false} onPreset={vi.fn()} />);
  expect(html).toContain('Windows Installer 缓存仅供查看');
  expect(html).toContain('1 / 1 条规则命中');
  expect(html).not.toContain('项系统任务');
  expect(html).not.toContain('772 B');
});

const installerCache = {
  package_count: 10, package_bytes: 750, registry_complete: true, directory_complete: true,
  unmatched_count: 3, unmatched_bytes: 120,
};

it('displays unmatched Installer files without suggesting they can be removed', () => {
  const html = renderToStaticMarkup(<InstallerCacheDetails lang="zh" cache={installerCache} />);
  expect(html).toContain('只读');
  expect(html).toContain('10 个 · 750 B');
  expect(html).toContain('未匹配到注册表引用');
  expect(html).toContain('3 个 · 120 B');
  expect(html).toContain('也会保留');
});

it.each(['registry_complete', 'directory_complete'])('hides unmatched counts when %s is false', (field) => {
  const cache = { ...installerCache, [field]: false };
  const html = renderToStaticMarkup(<InstallerCacheDetails lang="en" cache={cache} />);
  expect(html).toContain('Read-only');
  expect(html).toContain('Incomplete');
  expect(html).toContain('10 files · 750 B');
  expect(html).not.toContain('120 B');
});

it('reviews irreversible actions before lower-risk rows without modifying the source report', () => {
  const none = { count: 0, bytes: 0 };
  const ordinary: RuleCleanOutcome = {
    id: 'ordinary', name: { zh: '普通', en: 'Normal' }, description: null, warning: null,
    level: 3, dry_run: true, deleted_files: 1, deleted_bytes: 10, skipped_locked_files: 0,
    skipped_protected_files: 0, failed_files: 0, errors: [],
    actions: { permanent_delete: none, remove_driver: none, recycle: { count: 1, bytes: 10 } },
  };
  const highRisk = {
    ...ordinary, id: 'expert', name: { zh: '高级操作', en: 'Expert' }, level: 0,
    actions: { permanent_delete: { count: 1, bytes: 10 }, remove_driver: none, recycle: none },
    warning: { zh: '无法恢复', en: 'Cannot be undone' },
  };
  const report: CleanupExecutionReport = {
    total_deleted_bytes: 20, total_deleted_files: 2, total_skipped_files: 0, dry_run: true,
    outcomes: [ordinary, highRisk],
  };
  const html = renderToStaticMarkup(<CleanupDetails lang="zh" report={report} confirming />);
  expect(html).toContain('20 B');
  expect(html).toContain('将永久删除 1 项，无法从回收站还原。');
  expect(html).toContain('将移入回收站');
  expect(html).toContain('无法恢复');
  expect(html).toContain('5 分钟');
  expect(html.indexOf('高级操作')).toBeLessThan(html.indexOf('普通'));
  expect(report.outcomes[0]).toBe(ordinary);
});
