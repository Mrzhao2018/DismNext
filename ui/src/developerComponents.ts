import type { DeveloperComponent, Lang, Win32AppInfo } from './api';

type Kind = DeveloperComponent['kind'];
export const componentFamilies = ['windows', 'python', 'sdk', 'runtime', 'gpu'] as const;
export type ComponentFamily = typeof componentFamilies[number];

export const familyNames = {
  windows: { zh: 'Windows SDK', en: 'Windows SDK' },
  python: { zh: 'Python', en: 'Python' },
  sdk: { zh: '.NET SDK', en: '.NET SDK' },
  runtime: { zh: '.NET 运行时', en: '.NET runtimes' },
  gpu: { zh: 'CUDA / cuDNN', en: 'CUDA / cuDNN' },
};

const componentKinds = {
  windows_sdk: { family: 'windows', ...familyNames.windows },
  python: { family: 'python', ...familyNames.python },
  dotnet_sdk: { family: 'sdk', ...familyNames.sdk },
  dotnet_runtime: { family: 'runtime', zh: '.NET 运行时', en: '.NET Runtime' },
  desktop_runtime: { family: 'runtime', zh: '.NET 桌面运行时', en: '.NET Desktop Runtime' },
  aspnet_runtime: { family: 'runtime', zh: 'ASP.NET Core 运行时', en: 'ASP.NET Core Runtime' },
  cuda: { family: 'gpu', zh: 'CUDA Toolkit', en: 'CUDA Toolkit' },
  cudnn: { family: 'gpu', zh: 'cuDNN', en: 'cuDNN' },
} as const;

export function componentTitle(item: DeveloperComponent, lang: Lang) {
  return [componentKinds[item.kind][lang], item.version, item.arch].filter(Boolean).join(' ');
}

export function componentOverview(items: readonly DeveloperComponent[]) {
  const versions = new Map<Kind, Set<string>>();
  for (const { kind, version, paths } of items) {
    if (!version || !paths.length) continue;
    const distinct = versions.get(kind) ?? new Set<string>();
    distinct.add(version);
    versions.set(kind, distinct);
  }
  // The scanner has already deduplicated hard links across all components.
  const families = componentFamilies.map((family) => {
    const group = items.filter((item) => componentKinds[item.kind].family === family);
    let bytes: number | null = null;
    for (const item of group) {
      if (item.accounted_bytes !== null) bytes = (bytes ?? 0) + item.accounted_bytes;
    }
    return {
      family, count: group.length, bytes,
      partial: group.some((item) => item.partial || item.accounted_bytes === null),
    };
  });
  return { families, versions };
}

export function filterComponents(
  items: readonly DeveloperComponent[], family: ComponentFamily | null, query: string,
) {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    const kind = componentKinds[item.kind];
    if (family && kind.family !== family) return false;
    if (!q) return true;
    return [componentTitle(item, 'zh'), componentTitle(item, 'en'), ...item.paths,
      ...item.apps.map((app) => app.display_name), item.managed_by_vs ? 'Visual Studio Installer' : '']
      .some((value) => value.toLowerCase().includes(q));
  });
}

export interface ComponentTarget {
  label: string;
  ids: Set<string>;
}

// The handoff carries only a label and exact IDs. Never fall back to a name
// search if an entry disappeared between the scan and the desktop app refresh.
export function componentTarget(item: DeveloperComponent, lang: Lang): ComponentTarget | null {
  if (item.managed_by_vs) return null;
  const ids = new Set(item.apps.map((app) => app.id).filter((id) => id.trim().length > 0));
  return ids.size ? { label: componentTitle(item, lang), ids } : null;
}

export function matchDesktopApps<T extends Pick<Win32AppInfo, 'id'>>(apps: T[], target: ComponentTarget | null) {
  return target ? apps.filter((app) => target.ids.has(app.id)) : apps;
}

export function componentAdvice(item: DeveloperComponent, lang: Lang) {
  const zh = lang === 'zh';
  if (item.managed_by_vs) return zh
    ? '请在 Visual Studio Installer 中选择“修改”，核对工作负载和单个组件。'
    : 'Use Modify in Visual Studio Installer to check workloads and individual components.';
  switch (componentKinds[item.kind].family) {
    case 'windows': return zh
      ? '检查项目指定的 Windows SDK 版本和构建工具要求。Visual Studio 安装的组件请通过 Visual Studio Installer 管理。'
      : 'Check the Windows SDK version pinned by projects and build tools. Manage Visual Studio components in Visual Studio Installer.';
    case 'python': return zh
      ? '先检查项目、脚本和虚拟环境使用的解释器。移除基础 Python 版本可能使虚拟环境失效。'
      : 'Check which interpreter your projects, scripts and virtual environments use. Removing a base Python version can break virtual environments.';
    case 'sdk': return zh
      ? '检查项目的 global.json 和构建脚本是否锁定此 SDK。较高版本不一定满足项目要求。'
      : 'Check global.json and build scripts for pinned SDK versions. A newer SDK may not meet project requirements.';
    case 'runtime': return zh
      ? '多个应用可能共享此运行时。请先核对所需的运行时类型、主版本和架构。'
      : 'Several apps may share this runtime. Check each app’s required runtime, major version and architecture.';
    case 'gpu': return zh
      ? '核对机器学习框架与 CUDA、cuDNN 的兼容版本。请保留显卡驱动。'
      : 'Check CUDA and cuDNN compatibility with your machine learning frameworks. Keep the graphics driver installed.';
  }
}
