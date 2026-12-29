import type { Lang } from './api';

const navigation = {
  dashboard: { zh: '系统概览', en: 'Dashboard' },
  cleanup: { zh: '空间回收', en: 'Disk cleanup' },
  diskmap: { zh: '空间分析', en: 'Disk analysis' },
  systemspace: { zh: '系统空间诊断', en: 'Windows storage' },
  appspace: { zh: '应用占用', en: 'App storage' },
  drivers: { zh: '驱动管理', en: 'Drivers' },
  features: { zh: '可选功能', en: 'Windows features' },
  optimize: { zh: '系统优化', en: 'Optimization' },
  startup: { zh: '开机启动项', en: 'Startup' },
  appx: { zh: '应用卸载管理', en: 'Manage apps' },
  rescue: { zh: '系统急救箱', en: 'System repair' },
  snapshots: { zh: '快照回滚', en: 'Snapshots' },
} as const;

export function navigationLabel(tab: keyof typeof navigation, lang: Lang) {
  return navigation[tab][lang];
}
