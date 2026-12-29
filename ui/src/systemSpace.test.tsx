import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentAnalysis, DriverLink, SystemArea, SystemSpaceReport } from './api';
import { exclusiveTotal } from './appSpace';
import { areaBreakdown, componentMessage, driverRows, isAbsent } from './systemSpace';
import { SystemDetails, SystemResults } from './views/SystemSpaceView';

const folder = (key: string, path: string, allocated_bytes: number | null) =>
  ({ key, path, allocated_bytes, partial: allocated_bytes === null });
const area: SystemArea = {
  id: 'winsxs', allocated_bytes: 100, exclusive_bytes: 60, shared_bytes: 40, cross_category_bytes: 5,
  partial: false, locations: [folder('components', 'test', 50), folder('temp', 'temp', 3), folder('temp', 'tmp', 2)],
};
const component: ComponentAnalysis = {
  status: 'requires_admin', actual_size: null, shared_size: null, backups_size: null, cache_size: null,
  recommended: null, last_cleanup: null, reclaimable_packages: null,
};
const report: SystemSpaceReport = {
  usage: { areas: [area], allocated_bytes: 100, shared_bytes: 40, file_count: 12, hard_link_aliases: 3, partial: false },
  component, drivers: [], installer: { partial: false, package_count: 3, linked_count: 1, conflict_count: 1,
    products: [{ name: 'Product A', package_count: 1, logical_bytes: 2048 }] },
};
const actions = { onManage: vi.fn(), onOpenRule: vi.fn() };
const markup = (a: SystemArea, data = report) =>
  renderToStaticMarkup(<SystemDetails {...actions} lang="zh" area={a} report={data}/>);

describe('Windows storage diagnostics', () => {
  it('counts shared and cross-category bytes once, groups location rows and never adds DISM values', () => {
    const groups = areaBreakdown(area);
    expect(groups.map((g) => [g.key, g.allocated_bytes])).toEqual([
      ['components', 50], ['shared', 40], ['temp', 5], ['cross', 5],
    ]);
    expect(groups.reduce((n, g) => n + (g.allocated_bytes ?? 0), 0)).toBe(area.allocated_bytes);
    expect(exclusiveTotal(report.usage)).toBe(60);
    const html = markup(area, { ...report, component: { ...component, status: 'ready',
      actual_size: '16.20 GB', shared_size: '8.11 GB', recommended: false, reclaimable_packages: 0 } });
    expect(html).toContain('16.20 GB');
    expect(html).toContain('当前不建议');
    expect(html).toContain('100 B');
    expect(html).not.toContain('24.31 GB');
  });

  it('distinguishes no folder from partial measurements, including known zero', () => {
    const missing = { ...area, locations: [], allocated_bytes: null, exclusive_bytes: null, shared_bytes: null, cross_category_bytes: null };
    expect(isAbsent(missing)).toBe(true);
    expect(isAbsent({ ...missing, partial: true })).toBe(false);
    const unknown = { ...missing, partial: true, locations: [folder('native', 'x', null)] };
    expect(areaBreakdown(unknown)[0]).toEqual({ key: 'native', allocated_bytes: null, partial: true });
    expect(areaBreakdown({ ...unknown, locations: [...unknown.locations, folder('native', 'y', 0)] })[0])
      .toEqual({ key: 'native', allocated_bytes: 0, partial: true });
    expect(markup(missing)).toContain('未找到');
    expect(markup(unknown)).toContain('横线表示未知');
  });

  it('does not infer cleanup advice from privilege, missing results or an incomplete response', () => {
    for (const status of ['requires_admin', 'unavailable', 'timeout', 'busy', 'partial'] as const) {
      expect(componentMessage({ ...component, status, recommended: true }, 'zh')).not.toContain('DISM 建议清理');
    }
    const html = renderToStaticMarkup(<SystemResults {...actions} report={report} lang="zh"/>);
    expect(html).toContain('标准权限下可查看文件占用');
    expect(html).not.toContain('可回收包数');
    expect(html).not.toMatch(/执行清理|立即清理|checkbox/);
    expect(actions.onOpenRule).not.toHaveBeenCalled();
  });

  it('marks installer associations as logical sizes and keeps conflicts out of cleanup', () => {
    const html = markup({ ...area, id: 'installer' });
    expect(html).toContain('Product A');
    expect(html).toContain('逻辑大小');
    expect(html).toContain('归属冲突');
    expect(html).toContain('也应保留');
    expect(html).not.toContain('可回收包数');
  });

  it('never guesses a driver status from similar folder names or missing metadata', () => {
    const record: DriverLink = { folder: 'Sample', original_name: 'demo.inf', published_name: 'oem3.inf',
      version: '1.0', status: 'in_use', newer_version: null, provider: 'Test' };
    const rows = driverRows([folder('package', 'C:\\test\\sample', 4), folder('package', 'C:\\test\\Sample2', 10),
      folder('other', 'C:\\test', 18)], [record]);
    expect(rows.map((r) => r.status)).toEqual(['unknown', 'in_use']);
    expect(rows[0].record).toBeUndefined();
  });
});
