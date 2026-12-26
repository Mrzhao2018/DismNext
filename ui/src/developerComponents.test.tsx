import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DeveloperComponent, DeveloperComponentReport } from './api';
import {
  componentAdvice, componentOverview, componentTarget, filterComponents, matchDesktopApps,
} from './developerComponents';
import { ComponentResults } from './views/DeveloperComponentsPanel';

const python: DeveloperComponent = {
  kind: 'python', version: '3.12.2', arch: 'x64', paths: ['C:\\Tools\\Py312'],
  apps: [{ id: 'app-a', display_name: 'Python Core' }, { id: 'app-b', display_name: 'Python Tools' }],
  managed_by_vs: false, allocated_bytes: 100, accounted_bytes: 80, file_count: 2, partial: false,
  newer_version: '3.13.1',
};
const newer = { ...python, version: '3.13.1', paths: ['C:\\Tools\\Py313'], newer_version: null, apps: [] };
const unknown = { ...python, paths: [], version: '3.9', allocated_bytes: null, accounted_bytes: null, newer_version: null };

describe('developer component inventory', () => {
  it('uses shared-file contributions for the overview, distinguishing unknown sizes from measured zero', () => {
    const { families, versions } = componentOverview([
      python, newer, unknown, { ...newer, arch: 'arm64' },
      { ...unknown, kind: 'dotnet_runtime' },
      { ...python, kind: 'cuda', accounted_bytes: 0 },
      { ...python, kind: 'dotnet_sdk', partial: true },
    ]);
    expect(families.find((f) => f.family === 'python')).toMatchObject({ bytes: 240, count: 4, partial: true });
    expect(families.find((f) => f.family === 'runtime')).toMatchObject({ bytes: null, partial: true });
    expect(families.find((f) => f.family === 'gpu')).toMatchObject({ bytes: 0, partial: false });
    expect(families.find((f) => f.family === 'sdk')).toMatchObject({ bytes: 80, partial: true });
    expect(versions.get('python')).toEqual(new Set(['3.12.2', '3.13.1']));
  });

  it('combines family filtering with localized names, architecture, registered names and paths', () => {
    const items: DeveloperComponent[] = [
      python, { ...newer, kind: 'desktop_runtime' }, { ...newer, kind: 'aspnet_runtime' },
      { ...newer, kind: 'dotnet_runtime' }, { ...newer, kind: 'cudnn' }, { ...newer, kind: 'cuda' },
    ];
    expect(filterComponents(items, 'runtime', '运行时')).toHaveLength(3);
    expect(filterComponents(items, 'runtime', 'desktop')).toEqual([items[1]]);
    expect(filterComponents(items, 'gpu', 'X64')).toHaveLength(2);
    expect(filterComponents(items, 'python', 'PY312')).toEqual([python]);
    expect(filterComponents(items, null, '  python Core ')).toEqual([python]);
    expect(filterComponents(items, 'runtime', '3.12.2')).toHaveLength(0);
  });

  it('passes only an exact set of opaque IDs and never falls back to a similar name', () => {
    const target = componentTarget(python, 'zh');
    expect(target).toEqual({ label: 'Python 3.12.2 x64', ids: new Set(['app-a', 'app-b']) });
    const apps = [...python.apps, { id: 'app-a-2', display_name: 'Python Core' }];
    expect(matchDesktopApps(apps, target)).toEqual(python.apps);
    expect(matchDesktopApps([apps[2]], target)).toEqual([]);
    expect(matchDesktopApps(apps, null)).toEqual(apps);
    expect(componentTarget(newer, 'zh')).toBeNull();
    const managed = { ...python, managed_by_vs: true };
    expect(componentTarget(managed, 'en')).toBeNull();
    expect(componentAdvice(managed, 'en')).toContain('Visual Studio Installer');
  });

  it('shows the server version hint and individual size, with a distinct partial overview', () => {
    const report: DeveloperComponentReport = {
      items: [python, newer, { ...unknown, managed_by_vs: true }], allocated_bytes: 160,
      hard_link_aliases: 3, file_count: 4, partial: true,
    };
    const html = renderToStaticMarkup(<ComponentResults report={report} lang="zh" onLocate={vi.fn()} />);
    expect(html).toContain('160 B');
    expect(html).toContain('100 B');
    expect(html).toContain('同架构另有较高版本 3.13.1');
    expect(html).toContain('2 个版本并存');
    expect(html).toContain('占用未知');
    expect(html).toContain('Visual Studio Installer');
    expect(html.match(/定位卸载项/g)).toHaveLength(1);
    expect(html).not.toContain('确认卸载');
  });

  it('shows an empty scan separately from a filtered-out list', () => {
    const report = { items: [], allocated_bytes: null, hard_link_aliases: 0, file_count: 0, partial: false };
    const html = renderToStaticMarkup(<ComponentResults report={report} lang="en" onLocate={vi.fn()} />);
    expect(html).toContain('No supported developer components');
    expect(html).not.toContain('No matching components');
  });
});
