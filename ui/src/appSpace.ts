import { formatBytes, type AppSpaceApp, type AppSpaceReport, type Lang, type SpaceCategory } from './api';
import type { CleanupSummary } from './cleanupHistory';
import { ARCHIVE_RULE } from './cleanupSelection';

export const appTypes: Record<string, { zh: string; en: string; mark: string; query: string; color: string }> = {
  codex: { zh: 'Codex', en: 'Codex', mark: 'CX', query: 'Codex', color: '#117b70' },
  nvidia: { zh: 'NVIDIA', en: 'NVIDIA', mark: 'NV', query: 'NVIDIA', color: '#47780b' },
  wechat: { zh: '微信与企业微信', en: 'WeChat & WeCom', mark: '微', query: '微信', color: '#087d45' },
  qq: { zh: 'QQ', en: 'QQ', mark: 'QQ', query: 'QQ', color: '#1579af' },
  chrome: { zh: 'Chrome', en: 'Chrome', mark: 'CH', query: 'Chrome', color: '#bb5523' },
  edge: { zh: 'Edge', en: 'Edge', mark: 'ED', query: 'Microsoft Edge', color: '#087f91' },
  vscode: { zh: 'VS Code', en: 'VS Code', mark: 'VS', query: 'Visual Studio Code', color: '#2767bd' },
  jetbrains: { zh: 'JetBrains', en: 'JetBrains', mark: 'JB', query: 'JetBrains', color: '#9747ad' },
};

export const categoryNames = {
  install: { zh: '程序本体', en: 'Application', color: '#7065e6' },
  data: { zh: '应用数据', en: 'App data', color: '#4287dc' },
  protected: { zh: '需保留的数据', en: 'Protected data', color: '#147e84' },
  cache: { zh: '缓存', en: 'Cache', color: '#da8d29' },
  update: { zh: '更新包', en: 'Updates', color: '#be628e' },
  runtime: { zh: '运行时', en: 'Runtimes', color: '#8e60cb' },
  cross: { zh: '应用内跨分类', en: 'Across categories', color: '#2a99ad' },
  shared: { zh: '共享或归属未定', en: 'Shared or uncertain', color: '#8993a7' },
};

export function spaceLabel(app: AppSpaceApp, lang: Lang) {
  return appTypes[app.id]?.[lang] ?? app.name;
}

export function size(value: number | null) {
  return value === null ? '—' : formatBytes(value);
}

export function exclusiveTotal(report: Pick<AppSpaceReport, 'allocated_bytes' | 'shared_bytes'>) {
  if (report.allocated_bytes === null || report.shared_bytes === null) return null;
  const exclusive = report.allocated_bytes - report.shared_bytes;
  return exclusive >= 0 ? exclusive : null;
}

export function rankApps(apps: AppSpaceApp[], query: string, sort: 'exclusive' | 'cache' | 'name', lang: Lang) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  const label = (app: AppSpaceApp) => spaceLabel(app, lang);
  const bytes = (app: AppSpaceApp) => sort === 'cache' ? categoryBytes(app, 'cache') : app.exclusive_bytes;
  return apps.filter((app) => {
    const type = appTypes[app.id];
    const source = [app.id, app.name, type?.zh, type?.en, type?.query].join(' ').toLowerCase();
    return terms.every((word) => source.includes(word));
  }).sort((a, b) => (sort === 'name' ? 0 : (bytes(b) ?? -1) - (bytes(a) ?? -1))
    || label(a).localeCompare(label(b), lang));
}

// Locations carry exclusive portions only. Shared bytes appear once per app.
export function categoryBytes(app: AppSpaceApp, kind: SpaceCategory | 'shared' | 'cross') {
  if (kind === 'cross') return app.cross_category_bytes;
  if (kind === 'shared') return app.shared_bytes;
  const rows = app.locations.filter((row) => row.category === kind);
  if (!rows.length) return app.partial ? null : 0;
  const known = rows.flatMap(({ allocated_bytes: n }) => n === null ? [] : [n]);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

export function spaceBreakdown(app: AppSpaceApp) {
  const kinds = Object.keys(categoryNames) as (keyof typeof categoryNames)[];
  return kinds.map((kind) => ({ kind, bytes: categoryBytes(app, kind), ...categoryNames[kind] }))
    .filter(({ kind, bytes }) => kind === 'cross' ? !!bytes : kind === 'shared' ? bytes !== 0 : app.locations.some((row) => row.category === kind))
    .sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1));
}

export function relatedRules(app: AppSpaceApp) {
  return [...new Set(app.rule_ids.filter((id) => /^clean-\d{3}$/.test(id) && id !== ARCHIVE_RULE))];
}

export function appActivity(app: AppSpaceApp, summary: CleanupSummary) {
  const rules = new Set(relatedRules(app));
  const runs = summary.records.filter((r) => r.rules.some((row) => row.id && rules.has(row.id)
    && (row.deleted_files || row.skipped_files || row.failed_files || row.directories)));
  return {
    count: runs.length,
    latest: runs[0]?.recorded_at,
    growth: summary.growth.filter((g) => rules.has(g.id)),
  };
}
