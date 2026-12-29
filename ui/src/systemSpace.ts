import type { ComponentAnalysis, DriverLink, Lang, SystemArea, SystemAreaId, SystemLocation } from './api';

export const zones = {
  winsxs: { zh: '组件存储', en: 'Component store', subtitle: 'WinSxS', color: '#6958d6' },
  installer: { zh: '安装与补丁缓存', en: 'Installer cache', subtitle: 'Windows Installer', color: '#167d9b' },
  assembly: { zh: '.NET 程序集', en: '.NET assemblies', subtitle: 'Assembly', color: '#4073c3' },
  drivers: { zh: '驱动仓库', en: 'Driver repository', subtitle: 'DriverStore', color: '#118073' },
  downloads: { zh: '驱动与更新下载', en: 'Update downloads', subtitle: 'NVIDIA', color: '#ae6618' },
} satisfies Record<SystemAreaId, Record<Lang | 'color' | 'subtitle', string>>;

const categories: Record<string, [string, string]> = {
  components: ['组件文件', 'Component files'], manifests: ['组件清单', 'Manifests'], backup: ['备份', 'Backup'],
  temp: ['临时数据', 'Temporary data'], baseline: ['基线缓存', 'Baseline cache'],
  msi: ['安装包 MSI', 'MSI installers'], msp: ['补丁包 MSP', 'MSP patches'],
  native: ['原生映像', 'Native images'], gac: ['全局程序集缓存', 'Global assembly cache'],
  package: ['驱动包', 'Driver packages'], driver_download: ['驱动安装包', 'Driver installers'],
  cross: ['区内跨分类', 'Across categories'], shared: ['共享或归属未定', 'Shared or uncertain'],
  other: ['其他文件', 'Other files'],
};

export function categoryLabel(key: string, lang: Lang, area: SystemAreaId) {
  if (key === 'cross' && area === 'drivers') return lang === 'zh' ? '仓库内跨包' : 'Across driver packages';
  return categories[key]?.[lang === 'zh' ? 0 : 1] ?? key;
}

export const isAbsent = (a: SystemArea) => !a.partial && !a.locations.length && a.allocated_bytes === null;

export function bySize(a: { allocated_bytes: number | null }, b: { allocated_bytes: number | null }) {
  return (b.allocated_bytes ?? -1) - (a.allocated_bytes ?? -1);
}

export function areaBreakdown(area: SystemArea) {
  const groups = new Map<string, { key: string; allocated_bytes: number | null; partial: boolean }>();
  for (const row of area.locations) {
    const g = groups.get(row.key) ?? { key: row.key, allocated_bytes: null, partial: false };
    if (row.allocated_bytes !== null) g.allocated_bytes = (g.allocated_bytes ?? 0) + row.allocated_bytes;
    g.partial ||= row.partial || row.allocated_bytes === null;
    groups.set(row.key, g);
  }
  for (const [key, bytes] of [['cross', area.cross_category_bytes], ['shared', area.shared_bytes]] as const) {
    if (bytes) groups.set(key, { key, allocated_bytes: bytes, partial: false });
  }
  return [...groups.values()].filter((g) => g.allocated_bytes !== 0 || g.partial || groups.size === 1).sort(bySize);
}

export const driverLabels = {
  in_use: { zh: '在用', en: 'In use' }, candidate: { zh: '旧版候选', en: 'Older candidate' },
  unknown: { zh: '状态未知', en: 'Unknown' }, other: { zh: '其他已登记', en: 'Other registered' },
};

export function driverRows(locations: SystemLocation[], drivers: DriverLink[]) {
  const folders = new Map(drivers.map((d) => [d.folder.toLowerCase(), d]));
  return locations.filter((r) => r.key === 'package').sort(bySize).map((location) => {
    const folder = location.path.split(/[\\/]/).pop() ?? '';
    const record = folders.get(folder.toLowerCase());
    return { location, folder, record, status: record?.status ?? 'unknown' };
  });
}

export function componentMessage(info: ComponentAnalysis, lang: Lang) {
  const zh = lang === 'zh';
  switch (info.status) {
    case 'requires_admin': return zh ? '标准权限下可查看文件占用。如需 DISM 建议，从右上角切换到管理员窗口后重新扫描。'
      : 'File sizes are shown. To see DISM advice, switch to an administrator window and scan again.';
    case 'timeout': return zh ? 'DISM 分析超时，已保留本次文件统计。' : 'DISM timed out. File measurements are still available.';
    case 'busy': return zh ? '有维护任务正在运行，请稍后重新扫描。' : 'A maintenance task is running. Scan again later.';
    case 'unavailable': return zh ? '未取得 DISM 分析结果，请稍后重试。' : 'DISM results unavailable. Try again later.';
    case 'partial': return zh ? '仅识别出部分 DISM 数据。请核实缺失信息后再决定是否维护。' : 'Partial DISM results. Check missing details before maintenance.';
    case 'ready':
      if (info.recommended === true) return zh ? 'DISM 建议清理被取代的组件。请先核对维护说明和回退影响。' : 'DISM recommends cleanup. Review rollback implications first.';
      if (info.recommended === false) return zh ? 'DISM 当前不建议清理组件存储。' : 'DISM does not recommend cleanup at this time.';
      return zh ? 'DISM 未提供清理建议。' : 'No recommendation from DISM.';
  }
}
