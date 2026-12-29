import type { DashboardTargetTab } from './views/DashboardView';
import type { Lang } from './api';
import { navigationLabel } from './i18n';

export const sections = [
  { zh: '', en: '', tabs: ['dashboard', 'cleanup', 'diskmap', 'appspace', 'systemspace'] },
  { zh: '系统管理', en: 'Management', tabs: ['startup', 'appx', 'drivers', 'features', 'optimize'] },
  { zh: '维护与恢复', en: 'Maintenance', tabs: ['rescue', 'snapshots'] },
] as const;

const terms: Record<DashboardTargetTab, string> = {
  dashboard: '首页 空间 体检报告 健康 system report',
  cleanup: '清理 垃圾 缓存 规则 清理预览 cleanup cache recycle',
  diskmap: '查重 重复文件 大文件 磁盘 历史 趋势 disk duplicate files history',
  systemspace: 'Windows 系统空间诊断中心 WinSxS 组件存储 DISM Installer 安装包 MSP MSI .NET 程序集 驱动仓库 DriverStore NVIDIA diagnostics assembly',
  appspace: '应用空间占用中心 排行 大小 缓存 storage footprint Codex NVIDIA 微信 企业微信 WeChat WeCom QQ Chrome Edge VS Code JetBrains',
  drivers: '备份 旧驱动 driver backup',
  features: 'Windows 功能 WSL Hyper-V .NET',
  optimize: '调整 注册表 性能 优化项 settings registry tweaks',
  startup: '开机自启 服务 计划任务 services tasks',
  appx: '预装 商店 软件卸载 桌面 应用 Win32 MSI AppX',
  rescue: '修复 维护 系统还原 DISM SFC CompactOS restore repair recovery',
  snapshots: '还原 备份 注册表 恢复 rollback registry',
};

export type Destination = DashboardTargetTab | 'developer' | 'apps' | 'components' | 'windows_apps';
export const shortcuts = {
  developer: { zh: '开发环境缓存', en: 'Developer caches', keywords: 'npm pnpm Cargo pip Go cache' },
  apps: { zh: '应用深度清理', en: 'App cleanup', keywords: '缓存 cache NVIDIA Steam PowerToys Codex' },
  components: { zh: '开发组件', en: 'Developer components', keywords: 'Windows SDK Python CUDA cuDNN .NET' },
  windows_apps: { zh: 'WindowsApps 多版本管理', en: 'WindowsApps inventory', keywords: '商店应用 版本 占用 CSV WinDirStat' },
};

export function destinations(lang: Lang, input: string) {
  const words = input.toLowerCase().trim().split(/\s+/);
  const pages = sections.flatMap(({ tabs }) => tabs.map((id) => ({
    id, page: id, name: navigationLabel(id, lang), keywords: terms[id],
  })));
  const links = (Object.keys(shortcuts) as (keyof typeof shortcuts)[]).map((id) => ({
    id, page: id === 'components' || id === 'windows_apps' ? 'appx' as const : 'cleanup' as const,
    name: shortcuts[id][lang], keywords: shortcuts[id].keywords,
  }));
  return [...pages, ...links].filter(({ id, name, keywords }) => {
    const alias = id in shortcuts ? shortcuts[id as keyof typeof shortcuts][lang === 'zh' ? 'en' : 'zh']
      : navigationLabel(id as DashboardTargetTab, lang === 'zh' ? 'en' : 'zh');
    const haystack = [name, alias, id, keywords].join(' ').toLowerCase();
    return words.every((word) => haystack.includes(word));
  }).sort((a, b) => Number(b.name.toLowerCase().startsWith(words[0])) - Number(a.name.toLowerCase().startsWith(words[0])));
}
