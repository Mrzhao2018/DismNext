import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AppxPackageInfo, WindowsAppsGroup, WindowsAppsVersion } from './api';
import { managementTarget, matchesGroup, protectionReason, rankGroups } from './windowsApps';
import { VersionDetails, WindowsAppsPanel } from './views/WindowsAppsPanel';

const version: WindowsAppsVersion = {
  package_full_name: 'Contoso.Tools_2.10.3.0_x64__123456789abcd', version: '2.10.3.0',
  arch: 'x64', install_location: 'C:\\Program Files\\WindowsApps\\Contoso.Tools_2.10.3.0_x64__123456789abcd',
  allocated_bytes: 256, exclusive_bytes: 0, partial: false, current_user: true,
  other_users: null, staged: null, framework: false, non_removable: false,
  dependents: [], protected: false, can_manage: true,
};
const pkg: AppxPackageInfo = {
  name: 'Contoso.Tools', package_full_name: version.package_full_name, category: 'user_app',
  install_location: version.install_location, version: version.version, arch: version.arch,
  protected: false, publisher_id: '123456789abcd', display_name: { en: 'Tools', zh: '工具' },
  description: { en: '', zh: '' },
};
const group: WindowsAppsGroup = {
  name: pkg.name, family_name: 'Contoso.Tools_123456789abcd', versions: [version],
  multi_version: false, allocated_bytes: 128, install_bytes: 128,
  user_data_bytes: 0, update_bytes: 0, partial: false,
};
const actions = { packages: [pkg], blocked: false, onReview: vi.fn() };

describe('WindowsApps inventory', () => {
  it('ranks by measured group contributions without mutating the report or treating unknown as zero', () => {
    const unknown = { ...group, family_name: 'a', allocated_bytes: null };
    const zero = { ...group, family_name: 'b', allocated_bytes: 0 };
    const bigger = { ...group, family_name: 'c', allocated_bytes: 200, versions: [] };
    const groups = [unknown, zero, group, bigger];
    expect(rankGroups(groups, 'all', '')).toEqual([bigger, group, zero, unknown]);
    expect(groups[0]).toBe(unknown);
    expect(rankGroups(groups, 'partial', '')).toEqual([unknown]);
  });

  it('uses the same-architecture flag and matches versions, dependencies and installation paths', () => {
    const other = { ...version, arch: 'arm64', dependents: ['Photo.Editor'] };
    const mixed = { ...group, versions: [version, other] };
    const multiple = { ...group, multi_version: true };
    expect(matchesGroup(mixed, 'multiple')).toBe(false);
    expect(rankGroups([mixed, multiple], 'multiple', ' 2.10.3 ')).toEqual([multiple]);
    expect(rankGroups([mixed, multiple], 'protected', 'photo.Ed')).toEqual([mixed]);
    expect(rankGroups([mixed], 'all', 'ARM64')).toEqual([mixed]);
    expect(rankGroups([group], 'all', 'WindowsApps')).toEqual([group]);
  });

  it('requires the exact available registration and rejects protected, staged or unknown versions', () => {
    expect(managementTarget(version, [pkg])).toBe(pkg);
    expect(managementTarget(version, [])).toBeUndefined();
    for (const replacement of ['3.0.0.0_x64__123456789abcd', '2.10.3.0_x86__123456789abcd', '2.10.3.0_x64__123456789abce']) {
      expect(managementTarget(version, [{ ...pkg, package_full_name: 'Contoso.Tools_' + replacement }])).toBeUndefined();
    }
    expect(managementTarget(version, [{ ...pkg, protected: true }])).toBeUndefined();
    expect(managementTarget(version, [{ ...pkg, category: 'system_core' }])).toBeUndefined();
    for (const change of [
      { current_user: null }, { current_user: false }, { staged: true }, { can_manage: false },
      { framework: true }, { non_removable: true }, { protected: true }, { dependents: ['Editor'] },
    ]) {
      expect(managementTarget({ ...version, ...change }, [pkg])).toBeUndefined();
      expect(protectionReason({ ...version, ...change }, 'en')).toBeTruthy();
    }
  });

  it('renders size, unknown registration status and dependencies without offering removal for a protected version', () => {
    const html = renderToStaticMarkup(<VersionDetails {...actions} lang="zh" version={version} />);
    expect(html).toContain('核对卸载');
    expect(html).toContain('独占 0 B');
    expect(html).toContain('其他用户注册 · 未知');
    const shared = { ...version, framework: true, dependents: ['Image.Editor'], exclusive_bytes: null };
    const en = renderToStaticMarkup(<VersionDetails {...actions} lang="en" version={shared} />);
    expect(en).toContain('Shared framework');
    expect(en).toContain('Image.Editor');
    expect(en).toContain('Exclusive —');
    expect(en).not.toContain('Review removal');
    const missing = renderToStaticMarkup(<VersionDetails {...actions} packages={[]} lang="zh" version={version} />);
    expect(missing).not.toContain('核对卸载');
    expect(missing).toContain('未匹配可管理的完整包名');
  });

  it('offers an optional CSV and requires a new scan after an app change', () => {
    const html = renderToStaticMarkup(<WindowsAppsPanel {...actions} lang="zh" stale />);
    expect(html).toContain('从 CSV 补充扫描');
    expect(html).toContain('扫描 WindowsApps');
    expect(html).toContain('应用清单已失效');
    expect(html).not.toContain('核对卸载');
  });
});
