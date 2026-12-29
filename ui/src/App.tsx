import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, FluentProvider, Spinner, Text, tokens } from '@fluentui/react-components';
import { Workspace } from './Workspace';
import { appTheme, textSizes, type TextSize } from './theme';
import type { Destination } from './navigation';
import {
  type CleanupRulesPayload,
  type CleanupScope,
  Lang,
  api,
} from './api';
import { DashboardTargetTab, DashboardView } from './views/DashboardView';
import { ScanStatusBar } from './ScanStatusBar';
import { MaintenanceProvider, MaintenanceStatusBar } from './MaintenanceJobs';
import { useScanJob } from './useScanJob';
import { calculateRecommendedBytes, scopeForRule } from './cleanupSelection';

const SpaceRecycleView = lazy(() =>
  import('./views/SpaceRecycleView').then((m) => ({ default: m.SpaceRecycleView }))
);
const SystemSpaceView = lazy(() => import('./views/SystemSpaceView'));
const AppSpaceView = lazy(() => import('./views/AppSpaceView'));
const OptimizationView = lazy(() =>
  import('./views/OptimizationView').then((m) => ({ default: m.OptimizationView }))
);
const SnapshotView = lazy(() =>
  import('./views/SnapshotView').then((m) => ({ default: m.SnapshotView }))
);
const DiskAnalyzerView = lazy(() =>
  import('./views/DiskAnalyzerView').then((m) => ({ default: m.DiskAnalyzerView }))
);
const StartupView = lazy(() =>
  import('./views/StartupView').then((m) => ({ default: m.StartupView }))
);
const AppxView = lazy(() =>
  import('./views/AppxView').then((m) => ({ default: m.AppxView }))
);
const DriverView = lazy(() =>
  import('./views/DriverView').then((m) => ({ default: m.DriverView }))
);
const FeaturesView = lazy(() =>
  import('./views/FeaturesView').then((m) => ({ default: m.FeaturesView }))
);
const RescueView = lazy(() =>
  import('./views/RescueView').then((m) => ({ default: m.RescueView }))
);

type NavTab = DashboardTargetTab;

const LANGUAGE_KEY = 'dismnext-language';
const THEME_KEY = 'dismnext-theme';

function storedPreference(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function savePreference(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The preference still applies for the current window.
  }
}

const fetchOptimizerGroups = async () => (await api.getOptimizerGroups()).groups;
const fetchSnapshots = async () => (await api.getSnapshots()).snapshots;

function useResource<T>(fetchData: () => Promise<T>, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Promise<void> | null>(null);

  const reload = useCallback(() => {
    if (pending.current) return pending.current;
    setError(null);
    const request = fetchData()
      .then(setData)
      .catch((failure: unknown) => setError(String(failure)))
      .finally(() => { pending.current = null; });
    pending.current = request;
    return request;
  }, [fetchData]);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  return { data, setData, error, reload };
}

const AppShell: React.FC<{
  size: TextSize;
  onSize: (size: TextSize) => void;
  dark: boolean;
  onToggleTheme: () => void;
}> = ({ dark, onToggleTheme, size, onSize }) => {
  const [requestedPanel, setRequestedPanel] = useState<{ mode: 'appx' | 'components' | 'windows_apps' | 'win32'; query?: string } | null>(null);
  const [storageRevision, setStorageRevision] = useState(0);
  const invalidateStorage = useCallback(() => setStorageRevision((n) => n + 1), []);
  const [lang, setLang] = useState<Lang>(() => storedPreference(LANGUAGE_KEY) === 'en' ? 'en' : 'zh');
  const [tab, setTab] = useState<NavTab>('dashboard');
  const [requestedRule, setRequestedRule] = useState<string | null>(null);
  const [visitedTabs, setVisitedTabs] = useState(() => new Set<NavTab>(['dashboard']));
  const navigate = useCallback((next: NavTab) => {
    setVisitedTabs((visited) => visited.has(next) ? visited : new Set([...visited, next]));
    setTab(next);
  }, []);
  const toggleLanguage = () => {
    const next = lang === 'zh' ? 'en' : 'zh';
    savePreference(LANGUAGE_KEY, next);
    setLang(next);
  };
  const system = useResource(api.getSysInfo);
  const cleanup = useResource(api.getCleanupRules);
  const optimizer = useResource(fetchOptimizerGroups, tab === 'optimize');
  const snapshotList = useResource(fetchSnapshots);
  const { data: sysPayload, setData: setSysPayload } = system;
  const { data: cleanupData, setData: setCleanupData } = cleanup;
  const cleanupEntries = cleanupData?.items ?? null;
  const cleanupSummary = cleanupData?.summary ?? null;
  const [cleanupScope, setCleanupScope] = useState<CleanupScope>('all');
  const [scopedScans, setScopedScans] = useState<Partial<Record<Exclude<CleanupScope, 'all'>, CleanupRulesPayload>>>({});
  const activeScan = cleanupScope === 'all' ? cleanupData : scopedScans[cleanupScope];
  const { data: optGroups, setData: setOptGroups } = optimizer;
  const { data: snapshots, setData: setSnapshots, reload: refreshSnapshots } = snapshotList;
  const cleanupScan = useScanJob();
  const scanning = Boolean(cleanupScan.active);
  const [scanError, setScanError] = useState<{ scope: CleanupScope; message: string } | null>(null);
  const [elevating, setElevating] = useState(false);
  const [elevationRelaunching, setElevationRelaunching] = useState(false);
  const [elevateErr, setElevateErr] = useState<string | null>(null);

  const handleElevate = async () => {
    setElevating(true);
    setElevateErr(null);
    try {
      const res = await api.elevate();
      if (res.relaunching) {
        setElevationRelaunching(true);
        return;
      }
      setSysPayload(await api.getSysInfo());
    } catch (e) {
      setElevateErr(String(e));
    } finally {
      setElevating(false);
    }
  };

  const handleScan = async (scope: CleanupScope = 'all') => {
    if (scanning) return;
    setScanError(null);
    try {
      const res = await cleanupScan.run({ kind: 'cleanup_rules', scope });
      if (!res) return;
      const data = { ...res, items: res.items.map((rule) => ({ scanned: true, rule })) };
      if (scope === 'all') {
        setCleanupData(data);
        setScopedScans({});
      } else {
        setScopedScans((prev) => ({ ...prev, [scope]: data }));
      }
    } catch (error) {
      setScanError({ scope, message: String(error) });
    }
  };

  const recommendedBytes = useMemo(
    () => cleanupEntries && calculateRecommendedBytes(cleanupEntries, cleanupSummary),
    [cleanupEntries, cleanupSummary]
  );

  const openRule = (id: string) => {
    const entry = cleanupEntries?.find(({ rule }) => rule.id === id)
      ?? Object.values(scopedScans).flatMap((scan) => scan.items).find(({ rule }) => rule.id === id);
    setCleanupScope(entry ? scopeForRule(entry.rule) : 'all');
    setRequestedRule(id);
    navigate('cleanup');
  };

  const openDestination = (id: Destination) => {
    if (id === 'developer' || id === 'apps') {
      setCleanupScope(id);
      navigate('cleanup');
    } else if (id === 'components' || id === 'windows_apps') {
      setRequestedPanel({ mode: id });
      navigate('appx');
    } else {
      navigate(id);
    }
  };

  const resourceFeedback = (label: string, error: string | null, retry: () => Promise<void>) => (
    error ? (
      <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Text style={{ color: tokens.colorPaletteRedForeground1 }}>{label} · {error}</Text>
        <Button size="small" onClick={() => void retry()}>{lang === 'zh' ? '重试' : 'Retry'}</Button>
      </div>
    ) : <Spinner size="small" label={label} />
  );

  const cleanupFeedback = (error: string | null) => resourceFeedback(
    lang === 'zh' ? '加载清理规则' : 'Load cleanup rules', error, cleanup.reload,
  );
  const snapshotFeedback = (error: string | null) => resourceFeedback(
    lang === 'zh' ? '加载快照' : 'Load snapshots', error, refreshSnapshots,
  );

  const viewLoading = (
    <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 60 }}>
      <Spinner label={lang === 'zh' ? '正在加载视图...' : 'Loading view...'} />
    </div>
  );

  return (
    <Workspace lang={lang} tab={tab} navigate={openDestination} onLanguage={toggleLanguage}
      size={size} onSize={onSize} dark={dark} onToggleTheme={onToggleTheme} payload={sysPayload}
      snapshots={snapshots?.length ?? null} onElevate={handleElevate} elevating={elevating}
      relaunching={elevationRelaunching} error={elevateErr}>
      {!sysPayload && resourceFeedback(lang === 'zh' ? '加载系统信息' : 'Load system info', system.error, system.reload)}
      <MaintenanceStatusBar lang={lang} />
      {(scanning || tab === 'dashboard' || tab === 'cleanup') && (
        <ScanStatusBar store={cleanupScan.statusStore} cancelled={cleanupScan.cancelled} cancel={cleanupScan.cancel} lang={lang} />
      )}
      {(tab === 'dashboard' || tab === 'cleanup') && scanError &&
        scanError.scope === (tab === 'dashboard' ? 'all' : cleanupScope) && resourceFeedback(
        lang === 'zh' ? '扫描清理规则' : 'Scan cleanup rules', scanError.message, () => handleScan(scanError.scope),
      )}
      {(tab === 'dashboard' || (tab === 'cleanup' && cleanupEntries !== null)) && cleanup.error && cleanupFeedback(cleanup.error)}
      {(tab === 'dashboard' || (tab === 'snapshots' && snapshots !== null)) && snapshotList.error && snapshotFeedback(snapshotList.error)}
      {tab === 'optimize' && optGroups !== null && optimizer.error && resourceFeedback(
        lang === 'zh' ? '加载系统优化项' : 'Load optimization controls', optimizer.error, optimizer.reload,
      )}
      <div className="dn-view" data-view={tab}>
        {visitedTabs.has('cleanup') && cleanupEntries !== null && (
          <div hidden={tab !== 'cleanup'} style={{ height: '100%' }}>
            <Suspense fallback={viewLoading}>
              <SpaceRecycleView
                visible={tab === 'cleanup'}
                scope={cleanupScope}
                onScopeChange={setCleanupScope}
                requestedRule={requestedRule}
                onRuleOpened={setRequestedRule}
                lang={lang}
                entries={activeScan?.items ?? cleanupEntries}
                summary={activeScan?.summary ?? null}
                inventory={activeScan?.inventory}
                recommendedBytes={cleanupScope === 'all' ? recommendedBytes : null}
                scanning={scanning}
                onScan={() => handleScan(cleanupScope)}
                onEntriesUpdated={(items) => {
                  setCleanupData({ items, summary: null });
                  setScopedScans({});
                }}
                onExecuted={async (sys) => {
                  invalidateStorage();
                  setSysPayload((prev) => (prev ? { ...prev, system: sys } : prev));
                  setCleanupData((prev) => prev && { ...prev, summary: null });
                  setScopedScans({});
                  // Refresh the catalog after mutations, but rescan only the active scope.
                  if (cleanupScope !== 'all') await cleanup.reload();
                  await handleScan(cleanupScope);
                }}
                onSystemTaskDone={async (sys) => {
                  invalidateStorage();
                  setScopedScans({});
                  setSysPayload((prev) => (prev ? { ...prev, system: sys } : prev));
                  setCleanupData((prev) => prev && { ...prev, summary: null });
                  await handleScan();
                }}
              />
            </Suspense>
          </div>
        )}
        {visitedTabs.has('systemspace') && (
          <div hidden={tab !== 'systemspace'} style={{ height: '100%' }}>
            <Suspense fallback={viewLoading}>
              <SystemSpaceView lang={lang} revision={storageRevision} isAdmin={!!sysPayload?.system.is_admin}
                onOpenRule={openRule} onManage={openDestination} />
            </Suspense>
          </div>
        )}
        {visitedTabs.has('appspace') && (
          <div hidden={tab !== 'appspace'} style={{ height: '100%' }}>
            <Suspense fallback={viewLoading}>
              <AppSpaceView lang={lang} visible={tab === 'appspace'} revision={storageRevision}
                rules={cleanupEntries} onOpenRule={openRule} onManage={(mode, query) => {
                  setRequestedPanel({ mode, query });
                  navigate('appx');
                }} />
            </Suspense>
          </div>
        )}
        {visitedTabs.has('diskmap') && (
          <div hidden={tab !== 'diskmap'} style={{ height: '100%' }}>
            <Suspense fallback={viewLoading}>
              <DiskAnalyzerView
                visible={tab === 'diskmap'}
                lang={lang}
                onOpenManager={openDestination}
                onOpenRule={openRule}
                onSystemUpdated={(sys) =>
                  setSysPayload((prev) => (prev ? { ...prev, system: sys } : prev))
                }
              />
            </Suspense>
          </div>
        )}
        <Suspense fallback={viewLoading}>
          <div hidden={tab !== 'dashboard'} style={{ height: '100%' }}>
            <DashboardView
              visible={tab === 'dashboard'}
              lang={lang}
              sysPayload={sysPayload}
              cleanupEntries={cleanupEntries}
              candidateBytes={cleanupSummary?.cleanable_bytes ?? null}
              recommendedBytes={recommendedBytes}
              snapshotCount={snapshots?.length ?? null}
              scanning={scanning}
              onScanCleanup={() => handleScan('all')}
              onRefreshSystem={system.reload}
              onNavigate={(target) => {
                if (target === 'appx') setRequestedPanel({ mode: 'appx' });
                if (target === 'cleanup') setCleanupScope('all');
                navigate(target);
              }}
              onSystemUpdated={(sys) =>
                setSysPayload((prev) => (prev ? { ...prev, system: sys } : prev))
              }
            />
          </div>
          {visitedTabs.has('features') && (
            <div hidden={tab !== 'features'} style={{ height: '100%' }}>
              <FeaturesView lang={lang} isAdmin={Boolean(sysPayload?.system.is_admin)} />
            </div>
          )}
          {visitedTabs.has('rescue') && (
            <div hidden={tab !== 'rescue'} style={{ height: '100%' }}>
              <RescueView lang={lang} isAdmin={Boolean(sysPayload?.system.is_admin)} />
            </div>
          )}
          {visitedTabs.has('appx') && (
            <div hidden={tab !== 'appx'} style={{ height: '100%' }}>
              <AppxView lang={lang} visible={tab === 'appx'} requestedPanel={requestedPanel} onStorageChanged={invalidateStorage} />
            </div>
          )}
          {tab === 'cleanup' ? (cleanupEntries === null ? cleanupFeedback(cleanup.error) : null
          ) : tab === 'diskmap' ? null : tab === 'drivers' ? (
            <DriverView lang={lang} isAdmin={Boolean(sysPayload?.system.is_admin)} onStorageChanged={invalidateStorage} />
          ) : tab === 'startup' ? (
            <StartupView lang={lang} isAdmin={Boolean(sysPayload?.system.is_admin)} />
          ) : tab === 'optimize' ? optGroups === null ? resourceFeedback(
            lang === 'zh' ? '加载系统优化项' : 'Load optimization controls', optimizer.error, optimizer.reload,
          ) : (
            <OptimizationView
              lang={lang}
              groups={optGroups}
              onGroupsUpdated={(next) => {
                setOptGroups(next);
                void refreshSnapshots();
              }}
              onSnapshotCreated={(snap) => setSnapshots((prev) => prev && [snap, ...prev.filter((item) => item.id !== snap.id)])}
              onJumpToSnapshots={() => navigate('snapshots')}
            />
          ) : tab === 'snapshots' && (snapshots === null ? snapshotFeedback(snapshotList.error) : (
            <SnapshotView
              lang={lang}
              snapshots={snapshots}
              onOpenOptimizer={() => navigate('optimize')}
              onRefresh={refreshSnapshots}
              onGroupsUpdated={setOptGroups}
            />
          ))}
        </Suspense>
      </div>
    </Workspace>
  );
};

class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const zh = storedPreference(LANGUAGE_KEY) !== 'en';
    return <div role="alert" style={{ padding: 24, display: 'flex', alignItems: 'center', gap: 12 }}>
      <Text>{zh ? '界面加载失败。' : 'The interface could not be loaded.'}</Text>
      <Button onClick={() => window.location.reload()}>{zh ? '重新加载' : 'Reload'}</Button>
    </div>;
  }
}

export default function App() {
  const [size, setSize] = useState<TextSize>(() =>
    textSizes.find((s) => s === storedPreference('dismnext-text-size')) ?? 'normal');
  const resize = (next: TextSize) => {
    savePreference('dismnext-text-size', next);
    setSize(next);
  };
  const [theme, setTheme] = useState<'dark' | 'light' | null>(() => {
    const saved = storedPreference(THEME_KEY);
    return saved === 'dark' || saved === 'light' ? saved : null;
  });
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  const dark = theme === null ? systemDark : theme === 'dark';
  const palette = useMemo(() => appTheme(dark, size), [dark, size]);
  const toggleTheme = () => {
    const next = dark ? 'light' : 'dark';
    savePreference(THEME_KEY, next);
    setTheme(next);
  };
  return (
    <FluentProvider theme={palette} style={{ colorScheme: dark ? 'dark' : 'light' }}>
      <AppErrorBoundary>
        <MaintenanceProvider>
          <AppShell dark={dark} onToggleTheme={toggleTheme} size={size} onSize={resize} />
        </MaintenanceProvider>
      </AppErrorBoundary>
    </FluentProvider>
  );
}
