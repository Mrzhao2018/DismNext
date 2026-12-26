import type { AppxPackageInfo, Lang, WindowsAppsGroup, WindowsAppsVersion } from './api';

export type WindowsAppsFilter = 'all' | 'multiple' | 'protected' | 'partial';

export function isProtected(version: WindowsAppsVersion) {
  return version.protected || version.framework || version.non_removable
    || version.staged === true || version.dependents.length > 0;
}

// Never substitute the latest version of the same app, another architecture,
// or an entry discovered only through an imported directory name.
export function managementTarget(version: WindowsAppsVersion, packages: readonly AppxPackageInfo[]) {
  if (!version.can_manage || version.current_user !== true || isProtected(version)
    || !version.package_full_name.trim()) return;
  return packages.find((pkg) => pkg.package_full_name === version.package_full_name
    && !pkg.protected && pkg.category !== 'framework' && pkg.category !== 'system_core');
}

export function protectionReason(version: WindowsAppsVersion, lang: Lang) {
  const zh = lang === 'zh';
  if (version.framework) return zh ? '共享框架' : 'Shared framework';
  if (version.non_removable) return zh ? '系统禁止卸载' : 'Removal disabled by Windows';
  if (version.staged) return zh ? '暂存包' : 'Staged package';
  if (version.dependents.length) return zh ? '其他应用依赖此版本' : 'Required by other apps';
  if (version.current_user === null) return zh ? '无法核实当前用户注册状态' : 'Current registration unverified';
  if (!version.current_user) return zh ? '当前用户未注册此版本' : 'Not registered for this user';
  if (version.protected) return zh ? '受保护的包' : 'Protected package';
  if (!version.can_manage) return zh ? '仅供查看' : 'Read only';
}

export function matchesGroup(group: WindowsAppsGroup, filter: WindowsAppsFilter) {
  switch (filter) {
    case 'all': return true;
    case 'multiple': return group.multi_version;
    case 'protected': return group.versions.some(isProtected);
    case 'partial': return group.partial || group.allocated_bytes === null
      || group.versions.some((v) => v.partial || v.allocated_bytes === null);
  }
}

export function rankGroups(groups: readonly WindowsAppsGroup[], filter: WindowsAppsFilter, query: string) {
  const text = query.trim().toLowerCase();
  const contains = (value: string) => value.toLowerCase().includes(text);
  return groups.filter((group) => matchesGroup(group, filter)
    && (!text || contains(group.name) || contains(group.family_name) || group.versions.some(
      (v) => [v.version, v.arch, v.package_full_name, v.install_location, ...v.dependents].some(contains),
    )))
    .sort((a, b) => (b.allocated_bytes ?? -1) - (a.allocated_bytes ?? -1)
      || a.family_name.localeCompare(b.family_name));
}
