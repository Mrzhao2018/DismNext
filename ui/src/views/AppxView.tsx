import { InventorySearch, useInventoryStyles } from './AppInventory';
import { VirtualList } from './VirtualList';
import { DeveloperComponentsPanel } from './DeveloperComponentsPanel';
import { WindowsAppsPanel } from './WindowsAppsPanel';
import { matchDesktopApps, type ComponentTarget } from '../developerComponents';
import { managementTarget } from '../windowsApps';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Select,
  MessageBar,
  MessageBarBody,
  Spinner,
  Tab,
  TabList,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  Apps20Regular,
  ArrowClockwise20Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Code20Regular,
  Desktop20Regular,
  FolderOpen20Regular,
  LockClosed16Regular,
  WindowApps20Regular,
} from '@fluentui/react-icons';
import {
  AppLeftoverItem,
  AppxCategory,
  AppxPackageInfo,
  Lang,
  LeftoverRecycleResult,
  LeftoverSkipReason,
  Win32AppInfo,
  Win32UninstallStatus,
  WindowsAppsVersion,
  api,
  formatBytes,
  pickText,
} from '../api';

interface Props {
  lang: Lang;
  requestedPanel?: { mode: 'appx' | 'components' | 'windows_apps' | 'win32'; query?: string } | null;
  onStorageChanged?: () => void;
  visible?: boolean;
}

const leftoverSkipLabels: Record<LeftoverSkipReason, { zh: string; en: string }> = {
  changed: { zh: '目录或内容已变更，请重新扫描。', en: 'The folder or its contents changed. Scan again.' },
  missing: { zh: '原路径下的目录已不存在。', en: 'The folder is no longer at its original path.' },
  protected: { zh: '路径受保护或包含重定向。', en: 'The path is protected or contains a redirect.' },
  unverifiable: { zh: '无法完整核对目录，请检查权限或占用状态后重新扫描。', en: 'Could not verify the whole folder. Check permissions or file locks and scan again.' },
};

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0, overflowY: 'auto',
    borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow2, fontVariantNumeric: 'tabular-nums',
  },
  tabs: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px 12px',
    flexWrap: 'wrap', padding: '3px 14px 0', borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
    '@media (max-width: 840px)': { paddingInline: '6px' },
  },
  tabCount: { marginLeft: '7px', fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2 },
  panel: { minHeight: '275px', flex: '1 1 0' },
  toolbar: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px', padding: '12px 18px',
    '@media (max-width: 840px)': { padding: '10px 12px' },
  },
  list: {
    display: 'flex', flexDirection: 'column', flex: '1 1 0', minHeight: '180px',
    marginInline: '16px', borderTop: '1px solid ' + tokens.colorNeutralStroke2,
    '@media (max-width: 840px)': { marginInline: '8px' },
  },
  filters: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px', padding: '0 16px 10px',
    '@media (max-width: 840px)': { paddingInline: '8px' },
  },
  filter: {
    minWidth: 0, fontSize: tokens.fontSizeBase200,
    '&[aria-pressed="true"]': { backgroundColor: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1 },
  },
  count: { marginLeft: 'auto', color: tokens.colorNeutralForeground2 },
  row: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '6px 16px',
    alignItems: 'center', padding: '6px 6px 6px 2px',
    '@media (max-width: 820px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
  },
  expand: {
    display: 'grid', gridTemplateColumns: '16px 36px minmax(0, 1fr) minmax(84px, auto)',
    textAlign: 'left', alignItems: 'center', gap: '10px', padding: '6px 4px',
    border: 'none', backgroundColor: 'transparent', color: 'inherit', font: 'inherit',
    cursor: 'pointer', minWidth: 0, borderRadius: tokens.borderRadiusMedium,
    ':hover': { color: tokens.colorBrandForeground1 },
    '@media (max-width: 900px)': { gridTemplateColumns: '16px minmax(0, 1fr) auto', gap: '6px' },
  },
  avatar: {
    display: 'grid', placeItems: 'center', width: '36px', height: '36px',
    fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold,
    borderRadius: tokens.borderRadiusMedium,
    '@media (max-width: 900px)': { display: 'none' },
  },
  stack: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 },
  metadata: {
    overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
    fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  amount: { textAlign: 'right', display: 'flex', flexDirection: 'column', gap: '3px' },
  actions: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '4px' },
  action: { minWidth: 0 },
  protection: { display: 'flex', gap: '5px', alignItems: 'center', color: tokens.colorNeutralForeground2, paddingInline: '6px' },
  dialog: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0, overflowWrap: 'anywhere' },
  summary: { display: 'flex', flexDirection: 'column', gap: '4px', padding: '12px 14px',
    backgroundColor: tokens.colorNeutralBackground2, borderRadius: tokens.borderRadiusMedium },
  leftoverRow: {
    display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 6px',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
    '&[data-selected="true"]': { backgroundColor: tokens.colorBrandBackground2 },
  },
  dialogActions: { flexWrap: 'wrap', gap: '8px' },
});

const categories = {
  all: { zh: '全部', en: 'All' },
  bloatware: { zh: '预装应用', en: 'Preinstalled' },
  user_app: { zh: '用户应用', en: 'User apps' },
  framework: { zh: '共享框架', en: 'Frameworks' },
  system_core: { zh: '系统核心', en: 'System core' },
};

const initialsPalette = [
  [tokens.colorBrandBackground2, tokens.colorBrandForeground1],
  [tokens.colorPaletteTealBackground2, tokens.colorPaletteTealForeground2],
  [tokens.colorPaletteBlueBackground2, tokens.colorPaletteBlueForeground2],
  [tokens.colorPalettePurpleBackground2, tokens.colorPalettePurpleForeground2],
  [tokens.colorPaletteSteelBackground2, tokens.colorPaletteSteelForeground2],
];

function AppInitial({ name }: { name: string }) {
  const styles = useStyles();
  const initial = name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? '·';
  const [backgroundColor, color] = initialsPalette[initial.charCodeAt(0) % initialsPalette.length];
  return <span aria-hidden="true" className={styles.avatar} style={{ backgroundColor, color }}>{initial}</span>;
}

const desktopKey = (app: Win32AppInfo) => app.id;
const storeKey = (pkg: AppxPackageInfo) => pkg.package_full_name;

function validInstallDate(value: string): string {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(value);
  // Registry dates can be malformed, and JS normalizes dates like February 30.
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : '';
}

export const AppxView: React.FC<Props> = ({ lang, requestedPanel, visible = true, onStorageChanged }) => {
  const styles = useStyles();
  const common = useInventoryStyles();
  const zh = lang === 'zh';
  const [desktopSort, setDesktopSort] = useState('size');
  const [expanded, setExpanded] = useState<string>();
  const [mode, setMode] = useState<'win32' | 'appx' | 'components' | 'windows_apps'>(requestedPanel?.mode ?? 'win32');
  const [componentFilter, setComponentFilter] = useState<ComponentTarget | null>(null);
  // Remounting also detaches a pending scan so a late result cannot restore stale component data.
  const [componentRevision, setComponentRevision] = useState(0);
  const invalidateComponents = useCallback(() => setComponentRevision((revision) => revision + 1), []);

  // Win32 / MSI desktop apps state
  const [win32Apps, setWin32Apps] = useState<Win32AppInfo[]>([]);
  const [loadingWin32, setLoadingWin32] = useState(true);
  const [win32Search, setWin32Search] = useState('');
  const deferredWin32Search = React.useDeferredValue(win32Search);
  const [confirmWin32, setConfirmWin32] = useState<Win32AppInfo | null>(null);
  const [launchingUninstall, setLaunchingUninstall] = useState(false);
  const [uninstall, setUninstall] = useState<Win32UninstallStatus | null | undefined>(undefined);
  const [checkingUninstall, setCheckingUninstall] = useState(false);

  // Leftover scanner modal state
  const [leftoverTitle, setLeftoverTitle] = useState('');
  const [leftoverLoading, setLeftoverLoading] = useState(false);
  const [leftoverError, setLeftoverError] = useState<string | null>(null);
  const [leftoverDialogOpen, setLeftoverDialogOpen] = useState(false);
  const [leftovers, setLeftovers] = useState<AppLeftoverItem[]>([]);
  const [selectedLeftovers, setSelectedLeftovers] = useState<Set<string>>(new Set());
  const [leftoverResults, setLeftoverResults] = useState<Map<string, LeftoverRecycleResult>>(new Map());
  const leftoverScan = React.useRef<(() => Promise<{ leftovers: AppLeftoverItem[] }>) | null>(null);
  const [recyclingLeftovers, setRecyclingLeftovers] = useState(false);
  const leftoverBusy = leftoverLoading || recyclingLeftovers;

  // Store / AppX state
  const [packages, setPackages] = useState<AppxPackageInfo[]>([]);
  const [loadingAppx, setLoadingAppx] = useState(true);
  const [cat, setCat] = useState<'all' | AppxCategory>('bloatware');
  const [appxSearch, setAppxSearch] = useState('');
  const deferredAppxSearch = React.useDeferredValue(appxSearch);
  const [confirmPkg, setConfirmPkg] = useState<AppxPackageInfo | null>(null);
  const [removingAppx, setRemovingAppx] = useState(false);
  const [windowsAppsRevision, setWindowsAppsRevision] = useState(0);
  const appxRequest = React.useRef(0);
  const pendingReview = React.useRef<WindowsAppsVersion | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || requestedPanel) {
      pendingReview.current = null;
      setConfirmPkg(null);
      setConfirmWin32(null);
      setLeftoverDialogOpen(false);
    }
  }, [requestedPanel, visible]);

  useEffect(() => {
    if (!requestedPanel) return;
    setComponentFilter(null);
    if (requestedPanel.mode === 'win32') {
      setExpanded(undefined);
      setWin32Search(requestedPanel.query ?? '');
    }
    if (requestedPanel.mode === 'appx') {
      setCat('all');
      setAppxSearch('');
    }
    setMode(requestedPanel.mode);
  }, [requestedPanel]);

  const win32Request = React.useRef(0);
  const loadWin32 = useCallback(async (target?: ComponentTarget) => {
    const request = ++win32Request.current;
    setLoadingWin32(true);
    setErrorMsg(null);
    // A failed refresh must not re-enable a stale uninstall action.
    setWin32Apps([]);
    try {
      const res = await api.getWin32Apps();
      if (request !== win32Request.current) return;
      setWin32Apps(res.apps);
      if (target && matchDesktopApps(res.apps, target).length !== target.ids.size) invalidateComponents();
    } catch (e) {
      if (request === win32Request.current) setErrorMsg(String(e));
    } finally {
      if (request === win32Request.current) setLoadingWin32(false);
    }
  }, [invalidateComponents]);

  const locateComponent = (target: ComponentTarget) => {
    setNotice(null);
    setWin32Search('');
    setComponentFilter(target);
    setMode('win32');
    setExpanded(undefined);
    void loadWin32(target);
  };

  const loadAppx = useCallback(async () => {
    const request = ++appxRequest.current;
    setLoadingAppx(true);
    setErrorMsg(null);
    try {
      const res = await api.getAppxPackages();
      if (request !== appxRequest.current) return;
      setPackages(res.packages);
      return res.packages;
    } catch (e) {
      if (request === appxRequest.current) {
        setPackages([]);
        setErrorMsg(String(e));
      }
    } finally {
      if (request === appxRequest.current) setLoadingAppx(false);
    }
  }, []);

  const reviewWindowsApp = async (version: WindowsAppsVersion) => {
    if (loadingAppx || removingAppx || pendingReview.current || !managementTarget(version, packages)) return;
    pendingReview.current = version;
    setNotice(null);
    const fresh = await loadAppx();
    // Do not open a dialog after the user switches to another tab.
    if (pendingReview.current !== version) return;
    pendingReview.current = null;
    if (!fresh) return;
    const target = managementTarget(version, fresh);
    if (target) setConfirmPkg(target);
    else {
      setWindowsAppsRevision((revision) => revision + 1);
      setErrorMsg(lang === 'zh' ? '应用注册信息已变更，无法核对所选版本。'
        : 'The selected version could not be verified against the current app list.');
    }
  };

  useEffect(() => {
    void loadWin32();
    void loadAppx();
  }, [loadWin32, loadAppx]);

  const pollUninstall = uninstall === undefined || uninstall?.state === 'running';
  useEffect(() => {
    if (!pollUninstall) return;
    let disposed = false;
    let timer: number | undefined;
    let pollError: string | null = null;

    const check = async () => {
      try {
        const { uninstall: status } = await api.getWin32UninstallStatus();
        if (disposed) return;
        if (pollError !== null) {
          const resolvedError = pollError;
          setErrorMsg((message) => message === resolvedError ? null : message);
          pollError = null;
        }
        setUninstall(status);
        if (status?.state !== 'running') {
          if (status?.state === 'completed') void loadWin32();
          return;
        }
      } catch (e) {
        if (disposed) return;
        pollError = String(e);
        setErrorMsg(pollError);
      }
      timer = window.setTimeout(check, 1000);
    };

    void check();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [pollUninstall, loadWin32]);

  const scopedApps = useMemo(() => matchDesktopApps(win32Apps, componentFilter), [win32Apps, componentFilter]);
  const filteredWin32 = useMemo(() => {
    const q = deferredWin32Search.trim().toLowerCase();
    const result = q ? scopedApps.filter((app) =>
      [app.display_name, app.publisher, app.install_location, app.display_version].some((v) => v.toLowerCase().includes(q))
    ) : scopedApps;
    if (desktopSort === 'size') return result;
    const collator = new Intl.Collator(lang, { numeric: true, sensitivity: 'base' });
    const byName = (a: Win32AppInfo, b: Win32AppInfo) => collator.compare(a.display_name, b.display_name);
    if (desktopSort !== 'date') return [...result].sort(byName);
    return result
      .map((app) => ({ app, date: validInstallDate(app.install_date) }))
      .sort((a, b) => b.date.localeCompare(a.date) || byName(a.app, b.app))
      .map(({ app }) => app);
  }, [scopedApps, deferredWin32Search, desktopSort, lang]);

  const counts = useMemo(() => {
    const map: Record<AppxCategory, number> = {
      bloatware: 0,
      user_app: 0,
      framework: 0,
      system_core: 0,
    };
    packages.forEach((p) => {
      map[p.category] += 1;
    });
    return map;
  }, [packages]);

  const filteredAppx = useMemo(() => {
    const q = deferredAppxSearch.trim().toLowerCase();
    return packages.filter((p) => {
      if (cat !== 'all' && p.category !== cat) return false;
      if (!q) return true;
      return [p.display_name.zh, p.display_name.en, p.name, p.package_full_name, p.install_location,
        p.description.zh, p.description.en].some((value) => value.toLowerCase().includes(q));
    });
  }, [packages, cat, deferredAppxSearch]);

  const reviewLeftovers = async (
    title: string,
    scan: () => Promise<{ leftovers: AppLeftoverItem[] }>,
  ) => {
    if (leftoverBusy) return;
    leftoverScan.current = scan;
    setLeftoverTitle(title);
    setLeftoverDialogOpen(true);
    setLeftoverLoading(true);
    setLeftoverError(null);
    setLeftovers([]);
    setSelectedLeftovers(new Set());
    setLeftoverResults(new Map());
    try {
      setLeftovers((await scan()).leftovers);
    } catch (e) {
      setLeftoverError(String(e));
    } finally {
      setLeftoverLoading(false);
    }
  };

  const handleLaunchWin32Uninstall = async (useQuiet: boolean) => {
    if (!confirmWin32) return;
    setLaunchingUninstall(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const status = await api.uninstallWin32App(confirmWin32.id, useQuiet);
      onStorageChanged?.();
      setConfirmWin32(null);
      invalidateComponents();
      setUninstall(status);
      if (status.state === 'completed') void loadWin32();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLaunchingUninstall(false);
    }
  };

  const handleUninstallStatus = async (dismiss: boolean) => {
    if (!uninstall) return;
    setCheckingUninstall(true);
    setErrorMsg(null);
    try {
      if (dismiss) {
        await api.dismissWin32Uninstall(uninstall.app_id);
        setUninstall(null);
      } else {
        const { uninstall: status } = await api.getWin32UninstallStatus();
        setUninstall(status);
        if (status?.state === 'completed') void loadWin32();
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setCheckingUninstall(false);
    }
  };

  const handleRecycleSelectedLeftovers = async () => {
    const targets = leftovers.flatMap(({ path, review }) =>
      selectedLeftovers.has(path) && review?.status === 'ready' ? [{ path, stamp: review.stamp }] : []);
    if (recyclingLeftovers || targets.length === 0) return;
    setRecyclingLeftovers(true);
    setLeftoverError(null);
    try {
      const { items } = await api.recycleAppLeftovers(targets);
      if (items.some((item) => item.status === 'recycled')) {
        invalidateComponents();
        onStorageChanged?.();
      }
      const resolved = new Set(items.filter((item) => item.status !== 'failed').map((item) => item.path));
      setLeftovers((prev) => prev.filter(({ path }) => !resolved.has(path)));
      setSelectedLeftovers(new Set(items.filter((item) => item.status === 'failed').map((item) => item.path)));
      setLeftoverResults((prev) => {
        const next = new Map(prev);
        for (const item of items) next.set(item.path, item);
        return next;
      });
    } catch (e) {
      setLeftoverError(String(e));
    } finally {
      setRecyclingLeftovers(false);
    }
  };

  const handleConfirmRemoveAppx = async () => {
    if (!confirmPkg || confirmPkg.protected || removingAppx || loadingAppx || !packages.includes(confirmPkg)) return;
    ++appxRequest.current;
    setRemovingAppx(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await api.removeAppxPackage(confirmPkg.package_full_name);
      invalidateComponents();
      setWindowsAppsRevision((revision) => revision + 1);
      setPackages(res.packages);
      onStorageChanged?.();
      setNotice(
        lang === 'zh'
          ? `已卸载应用：${pickText(confirmPkg.display_name, lang)}`
          : `Uninstalled package: ${pickText(confirmPkg.display_name, lang)}`
      );
      setConfirmPkg(null);
    } catch (e) {
      if (mode === 'windows_apps') {
        setConfirmPkg(null);
        setWindowsAppsRevision((revision) => revision + 1);
      }
      setErrorMsg(String(e));
    } finally {
      setRemovingAppx(false);
    }
  };

  const revealFolder = (path: string) => {
    if (!path) return null;
    const label = (zh ? '打开目录 ' : 'Open folder ') + path;
    return (
      <Button appearance="subtle" icon={<FolderOpen20Regular />} aria-label={label} title={label}
        onClick={() => { void api.revealInExplorer(path).catch((error) => setErrorMsg(String(error))); }} />
    );
  };

  const kindLabel = (kind: string) => {
    if (kind === 'install_dir') return lang === 'zh' ? '安装目录' : 'Install Dir';
    if (kind === 'appdata_local') return 'AppData\\Local';
    if (kind === 'appdata_roaming') return 'AppData\\Roaming';
    return 'ProgramData';
  };

  const matchLabel = {
    registered_install_location: lang === 'zh' ? '登记的安装路径' : 'Registered install path',
    application_name: lang === 'zh' ? '仅匹配应用名称' : 'Application name only',
    publisher_and_application_name: lang === 'zh' ? '匹配发布商及应用名称' : 'Publisher and application name',
  };
  const uninstallLabel = {
    running: lang === 'zh' ? '正在等待卸载程序退出。' : 'Waiting for the uninstaller to exit.',
    awaiting_verification: lang === 'zh'
      ? '卸载程序已退出，Windows 仍有安装记录。如果卸载窗口还开着，请完成操作后重新检查。'
      : 'The launcher exited and Windows still lists the app. If an uninstall window is open, finish it before checking again.',
    completed: lang === 'zh'
      ? '已确认卸载完成，可以扫描残留目录。'
      : 'Uninstallation verified. You can now scan for leftovers.',
    cancelled: lang === 'zh' ? '卸载已取消。' : 'Uninstallation was cancelled.',
    restart_required: lang === 'zh' ? 'Windows Installer 需要重启才能完成卸载。' : 'Windows Installer requires a restart to finish.',
    failed: lang === 'zh' ? '卸载程序返回错误。' : 'The uninstaller returned an error.',
  };
  const uninstallBusy = pollUninstall || uninstall?.state === 'awaiting_verification';
  const desktop = mode === 'win32';
  const loading = desktop ? loadingWin32 : loadingAppx;
  const total = desktop ? scopedApps.length : packages.length;
  const visibleCount = desktop ? filteredWin32.length : filteredAppx.length;
  const leftoverBytes = leftovers.reduce((sum, item) => selectedLeftovers.has(item.path)
    && item.review?.status === 'ready' ? sum + item.size_bytes : sum, 0);

  return (
    <div className={styles.root}>
      {errorMsg && !confirmPkg && !confirmWin32 && (
        <MessageBar intent="error">
          <MessageBarBody>{errorMsg}</MessageBarBody>
        </MessageBar>
      )}
      {notice && (
        <MessageBar intent="success">
          <MessageBarBody>{notice}</MessageBarBody>
        </MessageBar>
      )}
      {mode === 'win32' && uninstall && (
        <MessageBar intent={
          uninstall.state === 'completed' ? 'success'
            : uninstall.state === 'failed' ? 'error'
              : uninstall.state === 'restart_required' ? 'warning' : 'info'
        }>
          <MessageBarBody>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text>
                <strong>{uninstall.display_name}</strong> · {uninstallLabel[uninstall.state]}
                {uninstall.state === 'failed' && uninstall.exit_code !== null && ` (${uninstall.exit_code})`}
              </Text>
              {uninstall.state === 'completed' && (
                <Button
                  size="small"
                  disabled={leftoverBusy || checkingUninstall || launchingUninstall}
                  onClick={() => void reviewLeftovers(
                    uninstall.display_name,
                    () => api.scanWin32UninstallLeftovers(uninstall.app_id),
                  )}
                >
                  {lang === 'zh' ? '扫描残留' : 'Scan Leftovers'}
                </Button>
              )}
              {uninstall.state === 'awaiting_verification' && (
                <Button size="small" disabled={checkingUninstall} onClick={() => void handleUninstallStatus(false)}>
                  {lang === 'zh' ? '重新检查' : 'Check Again'}
                </Button>
              )}
              {uninstall.state !== 'running' && (
                <Button
                  size="small"
                  appearance="subtle"
                  disabled={checkingUninstall || launchingUninstall}
                  onClick={() => void handleUninstallStatus(true)}
                >
                  {lang === 'zh' ? '关闭状态' : 'Dismiss'}
                </Button>
              )}
            </div>
          </MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.tabs}>
        <TabList selectedValue={mode} style={{ flexWrap: 'wrap' }}
          aria-label={zh ? '应用管理' : 'App management'}
          onTabSelect={(_, { value }) => {
            if (value === 'win32' || value === 'appx' || value === 'components' || value === 'windows_apps') {
              if (value !== 'windows_apps') pendingReview.current = null;
              if (value !== 'win32') setComponentFilter(null);
              setMode(value);
            }
          }}>
          <Tab value="win32" icon={<Desktop20Regular />}>
            {zh ? '桌面软件' : 'Desktop apps'}
            {!loadingWin32 && <span className={styles.tabCount}>{win32Apps.length}</span>}
          </Tab>
          <Tab value="appx" icon={<Apps20Regular />}>
            {zh ? '商店与预装应用' : 'Store apps'}
            {!loadingAppx && <span className={styles.tabCount}>{packages.length}</span>}
          </Tab>
          <Tab value="components" icon={<Code20Regular />}>{zh ? '开发组件' : 'Developer components'}</Tab>
          <Tab value="windows_apps" icon={<WindowApps20Regular />}>WindowsApps</Tab>
        </TabList>
        {(desktop || mode === 'appx') && (
          <Button appearance="subtle" icon={<ArrowClockwise20Regular />} disabled={loading || removingAppx}
            onClick={() => (desktop ? void loadWin32(componentFilter ?? undefined) : void loadAppx())}>
            {zh ? '刷新' : 'Refresh'}
          </Button>
        )}
      </div>

      <div hidden={mode !== 'components'} className={styles.panel}>
        <DeveloperComponentsPanel key={componentRevision} lang={lang} onLocate={locateComponent}
          stale={componentRevision > 0}
          blocked={uninstallBusy || checkingUninstall || launchingUninstall || removingAppx} />
      </div>

      <div hidden={mode !== 'windows_apps'} className={styles.panel}>
        <WindowsAppsPanel key={windowsAppsRevision} lang={lang} packages={packages}
          searchRequest={requestedPanel?.mode === 'windows_apps' ? requestedPanel : null}
          onReview={(version) => void reviewWindowsApp(version)}
          stale={windowsAppsRevision > 0}
          blocked={loadingAppx || removingAppx || uninstallBusy || checkingUninstall || launchingUninstall} />
      </div>

      {mode === 'win32' && componentFilter && (
        <MessageBar intent={!loadingWin32 && scopedApps.length < componentFilter.ids.size ? 'warning' : 'info'}>
          <MessageBarBody>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text weight="semibold">{componentFilter.label}</Text>
              {!loadingWin32 && (
                <Text>
                  {lang === 'zh'
                    ? `已定位 ${scopedApps.length} / ${componentFilter.ids.size} 个卸载项`
                    : `Found ${scopedApps.length} of ${componentFilter.ids.size} linked entries`}
                  {scopedApps.length < componentFilter.ids.size && (lang === 'zh'
                    ? '，部分记录已不可用，请重新扫描开发组件。'
                    : '. Some entries are unavailable. Scan developer components again.')}
                </Text>
              )}
              <Button size="small" onClick={() => { setComponentFilter(null); setWin32Search(''); }}>
                {lang === 'zh' ? '清除筛选' : 'Clear filters'}
              </Button>
              <Button size="small" appearance="subtle" onClick={() => { setComponentFilter(null); setMode('components'); }}>
                {lang === 'zh' ? '返回开发组件' : 'Back to components'}
              </Button>
            </div>
          </MessageBarBody>
        </MessageBar>
      )}

      {(desktop || mode === 'appx') && <>
        <div className={styles.toolbar}>
          <InventorySearch lang={lang}
            label={desktop ? (zh ? '搜索桌面软件' : 'Search desktop apps') : (zh ? '搜索商店与预装应用' : 'Search Store apps')}
            placeholder={desktop ? (zh ? '名称、发布商、版本或路径' : 'Name, publisher, version or path')
              : (zh ? '名称、包名、版本或路径' : 'Name, package, version or path')}
            value={desktop ? win32Search : appxSearch} onChange={desktop ? setWin32Search : setAppxSearch} />
          {desktop && (
            <Select aria-label={zh ? '桌面软件排序' : 'Sort desktop apps'} value={desktopSort}
              onChange={(_, data) => setDesktopSort(data.value)}>
              <option value="size">{zh ? '估算大小从高到低' : 'Largest estimate first'}</option>
              <option value="date">{zh ? '最近安装优先' : 'Recently installed'}</option>
              <option value="name">{zh ? '按名称排序' : 'Name A–Z'}</option>
            </Select>
          )}
          {!loading && <span role="status" className={styles.count}>
            {visibleCount === total
              ? (zh ? '共 ' + total + ' 项' : total + ' apps')
              : (zh ? '显示 ' + visibleCount + ' / ' + total + ' 项' : visibleCount + ' of ' + total + ' apps')}
          </span>}
        </div>
        {!desktop && (
          <div role="group" aria-label={zh ? '按应用类别筛选' : 'Filter by category'} className={styles.filters}>
            {(Object.keys(categories) as (keyof typeof categories)[]).map((id) => (
              <Button key={id} appearance="subtle" className={styles.filter}
                aria-pressed={cat === id} onClick={() => setCat(id)}>
                {categories[id][lang]} {id === 'all' ? packages.length : counts[id]}
              </Button>
            ))}
          </div>
        )}
        <div className={styles.list}>
          {loading ? (
            <div className={common.empty}>
              <Spinner label={desktop ? (zh ? '正在读取桌面软件…' : 'Loading desktop apps…')
                : (zh ? '正在读取商店与预装应用…' : 'Loading Store apps…')} />
            </div>
          ) : !visibleCount ? (
            <div className={common.empty}>
              <Text>{desktop ? (zh ? '没有匹配的桌面软件。' : 'No matching desktop apps.')
                : (zh ? '当前分类下没有匹配的应用。' : 'No matches in this category.')}</Text>
              {(desktop ? win32Search : appxSearch || cat !== 'all') && (
                <Button onClick={() => {
                  if (desktop) setWin32Search('');
                  else { setAppxSearch(''); setCat('all'); }
                }}>{zh ? '清除搜索与筛选' : 'Reset search and filters'}</Button>
              )}
            </div>
          ) : desktop ? (
            <VirtualList key={'desktop-' + desktopSort + deferredWin32Search}
              rows={filteredWin32} getKey={desktopKey} estimate={68} gap={0}
              label={zh ? '桌面软件' : 'Desktop apps'} renderRow={(app) => {
                const open = expanded === app.id;
                const installed = validInstallDate(app.install_date);
                const metadata = [app.publisher || (zh ? '未知发布商' : 'Unknown publisher'),
                  app.display_version, installed && (zh ? '安装于 ' : 'Installed ') + installed]
                  .filter(Boolean).join(' · ');
                const scope = app.scope === 'user' ? (zh ? '当前用户' : 'User') : app.scope === 'system_x86' ? 'x86' : 'x64';
                return (
                  <div className={common.row}>
                    <div className={styles.row}>
                      <button className={styles.expand} type="button" aria-expanded={open}
                        onClick={() => setExpanded(open ? undefined : app.id)}>
                        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                        <AppInitial name={app.display_name} />
                        <span className={styles.stack}>
                          <Text truncate wrap={false} weight="semibold" title={app.display_name}>{app.display_name}</Text>
                          <span className={styles.metadata} title={metadata}>{metadata}</span>
                        </span>
                        <span className={styles.amount}>
                          <Text weight="semibold" title={zh ? '注册表估算大小' : 'Estimated size from registry'}>
                            {app.estimated_size_bytes > 0 ? formatBytes(app.estimated_size_bytes) : '—'}
                          </Text>
                          <span className={common.muted}>{app.is_msi && 'MSI · '}{scope}</span>
                        </span>
                      </button>
                      <div className={styles.actions}>
                        {revealFolder(app.install_location)}
                        <Button appearance="subtle" className={styles.action}
                          disabled={leftoverBusy || uninstall?.app_id === app.id}
                          onClick={() => void reviewLeftovers(
                            app.display_name,
                            () => api.scanAppLeftovers(app.display_name, app.publisher, app.install_location),
                          )}>
                          {zh ? '扫描残留' : 'Scan leftovers'}
                        </Button>
                        <Button className={styles.action}
                          disabled={uninstallBusy || checkingUninstall || launchingUninstall || removingAppx}
                          onClick={() => { setErrorMsg(null); setConfirmWin32(app); }}>
                          {zh ? '卸载' : 'Uninstall'}
                        </Button>
                      </div>
                    </div>
                    {open && <div className={common.details}>
                      <Text weight="semibold">{app.display_name}</Text>
                      <Text>{metadata}</Text>
                      <span className={common.path}>{app.install_location || (zh ? '未登记安装路径' : 'No registered install path')}</span>
                    </div>}
                  </div>
                );
              }} />
          ) : (
            <VirtualList key={'store-' + cat + deferredAppxSearch}
              rows={filteredAppx} getKey={storeKey} estimate={68} gap={0}
              label={zh ? '商店与预装应用' : 'Store and preinstalled apps'} renderRow={(pkg) => {
                const title = pickText(pkg.display_name, lang);
                const open = expanded === pkg.package_full_name;
                const description = pickText(pkg.description, lang);
                return (
                  <div className={common.row}>
                    <div className={styles.row}>
                      <button className={styles.expand} type="button" aria-expanded={open}
                        onClick={() => setExpanded(open ? undefined : pkg.package_full_name)}>
                        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                        <AppInitial name={title} />
                        <span className={styles.stack}>
                          <Text truncate wrap={false} weight="semibold" title={title}>{title}</Text>
                          <span className={styles.metadata} title={pkg.package_full_name}>
                            {cat === 'all' && categories[pkg.category][lang] + ' · '}{description || pkg.name}
                          </span>
                        </span>
                        <span className={styles.amount}>
                          <Text>{pkg.version}</Text>
                          <span className={common.muted}>{pkg.arch}</span>
                        </span>
                      </button>
                      <div className={styles.actions}>
                        {revealFolder(pkg.install_location)}
                        {pkg.protected ? (
                          <span className={styles.protection}><LockClosed16Regular />{zh ? '受保护' : 'Protected'}</span>
                        ) : (
                          <Button className={styles.action} disabled={removingAppx || uninstallBusy || checkingUninstall || launchingUninstall}
                            onClick={() => { setErrorMsg(null); setConfirmPkg(pkg); }}>
                            {zh ? '卸载' : 'Uninstall'}
                          </Button>
                        )}
                      </div>
                    </div>
                    {open && <div className={common.details}>
                      <Text weight="semibold">{title} · {categories[pkg.category][lang]}</Text>
                      {description && <Text>{description}</Text>}
                      <span className={common.path}>{pkg.package_full_name}</span>
                      {pkg.install_location && <span className={common.path}>{pkg.install_location}</span>}
                    </div>}
                  </div>
                );
              }} />
          )}
        </div>
      </>}

      {/* Win32 Uninstall confirmation dialog */}
      <Dialog
        open={visible && Boolean(confirmWin32)}
        onOpenChange={(_, d) => {
          if (!d.open && !launchingUninstall) setConfirmWin32(null);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{zh ? '核对桌面软件卸载' : 'Review desktop app removal'}</DialogTitle>
            <DialogContent>
              {confirmWin32 && <div className={styles.dialog}>
                <div className={styles.summary}>
                  <Text weight="semibold" size={400}>{confirmWin32.display_name}</Text>
                  <Text>{[confirmWin32.publisher, confirmWin32.display_version].filter(Boolean).join(' · ')}</Text>
                  {confirmWin32.install_location && <span className={common.path}>{confirmWin32.install_location}</span>}
                </div>
                <Text>{zh ? '将启动软件登记的卸载程序。确认卸载完成后，可以扫描残留目录。'
                  : 'The registered uninstaller will open. You can check for leftovers after removal is verified.'}</Text>
                {confirmWin32.uninstall_string && <div className={styles.stack}>
                  <Text weight="semibold">{zh ? '标准卸载命令' : 'Standard uninstall command'}</Text>
                  <span className={common.path}>{confirmWin32.uninstall_string}</span>
                </div>}
                {confirmWin32.quiet_uninstall_string && <div className={styles.stack}>
                  <Text weight="semibold">{zh ? '静默卸载可能跳过确认窗口' : 'Quiet uninstall may skip confirmation prompts'}</Text>
                  <span className={common.path}>{confirmWin32.quiet_uninstall_string}</span>
                </div>}
                {errorMsg && <MessageBar intent="error"><MessageBarBody>{errorMsg}</MessageBarBody></MessageBar>}
              </div>}
            </DialogContent>
            <DialogActions className={styles.dialogActions}>
              <Button disabled={launchingUninstall} onClick={() => setConfirmWin32(null)}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              {confirmWin32?.quiet_uninstall_string && (
                <Button disabled={launchingUninstall} onClick={() => void handleLaunchWin32Uninstall(true)}>
                  {zh ? '静默卸载' : 'Quiet uninstall'}
                </Button>
              )}
              {confirmWin32?.uninstall_string && (
                <Button appearance="primary" disabled={launchingUninstall}
                  onClick={() => void handleLaunchWin32Uninstall(false)}>
                  {launchingUninstall ? (zh ? '启动中…' : 'Launching…') : (zh ? '启动标准卸载' : 'Run uninstaller')}
                </Button>
              )}
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {/* Leftover cleanup review dialog */}
      <Dialog
        open={visible && leftoverDialogOpen}
        onOpenChange={(_, d) => {
          if (!d.open && !recyclingLeftovers) setLeftoverDialogOpen(false);
        }}
      >
        <DialogSurface style={{ maxWidth: 680 }}>
          <DialogBody>
            <DialogTitle>{zh ? '核对残留目录' : 'Review leftover folders'}</DialogTitle>
            <DialogContent>
              <div className={styles.dialog}>
                <div className={styles.summary}>
                  <Text size={400} weight="semibold">{leftoverTitle}</Text>
                  {!leftoverLoading && leftovers.length > 0 && <>
                    <Text>{zh ? '请逐项核对路径和匹配依据。部分目录中可能仍有个人数据。'
                      : 'Check each path and why it matched. Some folders may contain personal data.'}</Text>
                    <Text role="status" weight="semibold">
                      {zh ? '已选 ' + selectedLeftovers.size + ' 个目录' : selectedLeftovers.size + ' folders selected'}
                      {' · '}{formatBytes(leftoverBytes)}
                    </Text>
                  </>}
                </div>
                {leftoverError && (
                  <MessageBar intent="error"><MessageBarBody>{leftoverError}</MessageBarBody></MessageBar>
                )}
                {leftoverResults.size > 0 && (
                  <ul style={{ maxHeight: 168, overflowY: 'auto', overflowWrap: 'anywhere', paddingInlineStart: 20 }}>
                    {[...leftoverResults.values()].map((item) => (
                      <li key={item.path}>
                        <Text size={200} weight="semibold">
                          {item.status === 'recycled'
                            ? (lang === 'zh' ? '已移入回收站' : 'Recycled')
                            : item.status === 'skipped' ? (lang === 'zh' ? '已跳过' : 'Skipped') : (lang === 'zh' ? '失败' : 'Failed')}
                        </Text>
                        <Text size={200}> · {item.path}</Text>
                        <div>
                          <Text size={200}>
                            {item.status === 'recycled' ? formatBytes(item.size_bytes)
                              : item.status === 'skipped' ? leftoverSkipLabels[item.reason][lang] : item.error}
                          </Text>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {leftoverLoading ? (
                  <div style={{ padding: 24, display: 'flex', justifyContent: 'center' }}>
                    <Spinner label={lang === 'zh' ? '正在扫描 AppData / ProgramData / 安装目录...' : 'Scanning leftovers...'} />
                  </div>
                ) : leftovers.length === 0 ? (
                  !leftoverError && leftoverResults.size === 0 && <Text style={{ color: tokens.colorNeutralForeground3 }}>
                    {lang === 'zh'
                      ? '未检测到明显关联残留目录。'
                      : 'No candidate leftover folders detected.'}
                  </Text>
                ) : (
                  <div>
                    {leftovers.map((item) => {
                      const checked = selectedLeftovers.has(item.path);
                      const blocked = item.review?.status !== 'ready';
                      const reason = item.review?.status === 'blocked' ? item.review.reason : 'unverifiable';
                      return (
                        <div key={item.path} className={styles.leftoverRow} data-selected={checked}>
                            <Checkbox
                              checked={checked}
                              disabled={blocked || recyclingLeftovers}
                              aria-label={item.path}
                              onChange={() =>
                                setSelectedLeftovers((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(item.path)) next.delete(item.path);
                                  else next.add(item.path);
                                  return next;
                                })
                              }
                            />
                          <div className={styles.stack} style={{ flex: 1 }}>
                            <div className={common.line}>
                              <Badge appearance="tint" color={item.kind === 'install_dir' ? 'warning' : 'brand'}>
                                {kindLabel(item.kind)}
                              </Badge>
                              {!blocked && <Text weight="semibold">
                                {formatBytes(item.size_bytes)} · {item.file_count} {zh ? '个文件' : 'files'}
                              </Text>}
                              <span className={common.muted}>{matchLabel[item.match_basis]}</span>
                            </div>
                            <span className={common.path}>{item.path}</span>
                            {blocked && <Text>{leftoverSkipLabels[reason][lang]}</Text>}
                          </div>
                          <Button appearance="subtle" icon={<FolderOpen20Regular />}
                            aria-label={(zh ? '打开目录 ' : 'Open folder ') + item.path}
                            onClick={() => { void api.revealInExplorer(item.path).catch((error) => setLeftoverError(String(error))); }}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </DialogContent>
            <DialogActions className={styles.dialogActions}>
              <Button
                appearance="secondary"
                disabled={leftoverBusy}
                onClick={() => {
                  if (leftoverScan.current) void reviewLeftovers(leftoverTitle, leftoverScan.current);
                }}
              >
                {lang === 'zh' ? '重新扫描' : 'Scan Again'}
              </Button>
              <Button
                appearance="secondary"
                disabled={recyclingLeftovers}
                onClick={() => setLeftoverDialogOpen(false)}
              >
                {lang === 'zh' ? '关闭' : 'Close'}
              </Button>
              {leftovers.length > 0 && (
                <Button
                  appearance="primary"
                  disabled={recyclingLeftovers || selectedLeftovers.size === 0}
                  onClick={() => void handleRecycleSelectedLeftovers()}
                >
                  {recyclingLeftovers
                    ? lang === 'zh'
                      ? '正在移入回收站...'
                      : 'Recycling...'
                    : lang === 'zh'
                    ? `移入回收站 (${selectedLeftovers.size})`
                    : `Move to Recycle Bin (${selectedLeftovers.size})`}
                </Button>
              )}
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {/* AppX uninstall confirmation dialog */}
      <Dialog
        open={visible && Boolean(confirmPkg)}
        onOpenChange={(_, d) => {
          if (!d.open && !removingAppx) setConfirmPkg(null);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{zh ? '核对商店应用卸载' : 'Review Store app removal'}</DialogTitle>
            <DialogContent>
              {confirmPkg && <div className={styles.dialog}>
                <div className={styles.summary}>
                  <Text size={400} weight="semibold">{pickText(confirmPkg.display_name, lang)}</Text>
                  <Text>{confirmPkg.version} · {confirmPkg.arch}</Text>
                  <span className={common.path}>{confirmPkg.package_full_name}</span>
                </div>
                <MessageBar intent="warning">
                  <MessageBarBody>{zh ? '仅为当前用户卸载此版本，应用本地数据可能一并移除。'
                    : 'This removes the selected version for your account. Local app data may also be removed.'}</MessageBarBody>
                </MessageBar>
                {errorMsg && <MessageBar intent="error"><MessageBarBody>{errorMsg}</MessageBarBody></MessageBar>}
              </div>}
            </DialogContent>
            <DialogActions className={styles.dialogActions}>
              <Button appearance="secondary" disabled={removingAppx} onClick={() => setConfirmPkg(null)}>
                {lang === 'zh' ? '取消' : 'Cancel'}
              </Button>
              <Button appearance="primary" disabled={removingAppx} onClick={handleConfirmRemoveAppx}>
                {removingAppx
                  ? lang === 'zh'
                    ? '卸载中...'
                    : 'Uninstalling...'
                  : lang === 'zh'
                  ? '确认卸载'
                  : 'Uninstall'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
