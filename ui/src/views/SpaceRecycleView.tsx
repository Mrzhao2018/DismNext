import {
  ARCHIVE_RULE, calculateSelectedBytes, canSelectRule, createCleanupReviewGuard, type CleanupSelections, toggleCleanupRule,
  isCleanupRule, isReadOnlyRule, isRecommendedRule, measureSystemDiskChange, scopeForRule, scopeSelection,
} from '../cleanupSelection';
import { useMaintenance } from '../MaintenanceJobs';
import { CleanupOverview } from './CleanupOverview';
import { CleanupDetails } from './CleanupDetails';
import { CleanupHistoryDialog } from './CleanupHistoryDialog';
import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Select,
  Spinner,
  Tab,
  TabList,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import {
  Add20Regular,
  Apps20Regular,
  ArrowLeft20Regular,
  Broom24Regular,
  CheckmarkCircle16Regular,
  ChevronRight16Regular,
  Code20Regular,
  Delete24Regular,
  History20Regular,
  LockClosed16Regular,
  PlayRegular,
  Search20Regular,
  ShieldLock16Regular,
} from '@fluentui/react-icons';
import {
  ApiError,
  CleanupExecutionReport,
  CleanupReview,
  CleanupRuleEntry,
  CleanupScanResult,
  CleanupScanSummary,
  CleanupScope,
  Lang,
  PackageInventory,
  SystemInfo,
  api,
  formatBytes,
  pickText,
} from '../api';

interface Props {
  visible: boolean;
  scope: CleanupScope;
  onScopeChange: (scope: CleanupScope) => void;
  requestedRule?: string | null;
  onRuleOpened?: (id: null) => void;
  lang: Lang;
  entries: CleanupRuleEntry[];
  summary: CleanupScanSummary | null;
  inventory?: PackageInventory;
  recommendedBytes: number | null;
  scanning: boolean;
  onScan: () => Promise<void>;
  onEntriesUpdated?: (items: CleanupRuleEntry[]) => void;
  onExecuted: (system: SystemInfo) => Promise<void>;
  onSystemTaskDone?: (sys: SystemInfo) => Promise<void> | void;
}

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', gap: '12px', minWidth: 0,
    overflowY: 'auto', fontVariantNumeric: 'tabular-nums',
  },
  scope: {
    display: 'flex', gap: '8px 16px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
  },
  line: { display: 'flex', alignItems: 'center', gap: '6px 10px', flexWrap: 'wrap', minWidth: 0 },
  stack: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground2 },
  faint: { color: tokens.colorNeutralForeground3 },
  accented: { color: tokens.colorBrandForeground1 },
  destructive: {
    ':enabled': { backgroundColor: '#b42332', color: '#fff' },
    ':enabled:hover': { backgroundColor: '#981e2b', color: '#fff' },
    ':enabled:active': { backgroundColor: '#821923', color: '#fff' },
  },
  empty: { padding: '16px 10px', color: tokens.colorNeutralForeground3 },
  split: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1.46fr) minmax(302px, 1fr)',
    gap: '12px', flex: '1 0 250px', minHeight: 0,
    '@media (max-width: 960px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
  },
  card: {
    display: 'flex', flexDirection: 'column', backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusLarge, minWidth: 0, minHeight: 0, overflowX: 'hidden', overflowY: 'hidden',
  },
  compactHidden: { '@media (max-width: 960px)': { display: 'none' } },
  compactToggle: { '@media (min-width: 961px)': { display: 'none' } },
  filters: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px',
    padding: '14px 14px 10px', borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
  },
  filterTabs: { display: 'flex', width: '100%', flexWrap: 'wrap', gap: '4px', alignItems: 'center' },
  listScroll: { flex: 1, overflowY: 'auto', padding: '4px 8px 8px' },
  row: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 0,
    paddingLeft: '4px', borderRadius: tokens.borderRadiusMedium,
    ':hover': { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  rowActive: { backgroundColor: tokens.colorBrandBackground2 },
  rowButton: {
    display: 'flex', alignItems: 'center', gap: '10px',
    padding: '9px 8px 9px 4px', minWidth: 0, flex: 1, border: 'none', backgroundColor: 'transparent',
    color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer', borderRadius: tokens.borderRadiusMedium,
  },
  rowBody: { display: 'flex', flexDirection: 'column', gap: '2px', flex: 1, minWidth: 0 },
  rowInfo: {
    display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, color: tokens.colorNeutralForeground3,
  },
  rowEnd: {
    display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, color: tokens.colorNeutralForeground3,
  },
  drawer: { overflowY: 'auto', overflowWrap: 'anywhere' },
  drawerBody: {
    display: 'flex', flexDirection: 'column', gap: '12px', padding: '16px 18px', minWidth: 0,
  },
  section: {
    display: 'flex', flexDirection: 'column', gap: '8px',
    borderTop: '1px solid ' + tokens.colorNeutralStroke2, paddingTop: '12px',
  },
  back: {
    position: 'sticky', top: 0, zIndex: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center',
    gap: '6px', padding: '10px 12px', backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
  },
  fileRow: { display: 'flex', flexDirection: 'column', gap: '5px', padding: '6px 0' },
  path: {
    color: tokens.colorNeutralForeground2, fontFamily: 'Consolas, monospace',
    userSelect: 'text', overflowWrap: 'anywhere', display: 'block', marginTop: '4px',
  },
  fileSummary: { cursor: 'pointer', overflowWrap: 'anywhere' },
  footer: {
    display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
    padding: '12px 16px', borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
  },
});

// Switching scopes resets previews, search, dialogs and requests. Checkbox
// choices are stored separately and tied to the scan for each manual scope.
export const SpaceRecycleView: React.FC<Props> = (props) => {
  const { scope, summary } = props;
  const [selections, setSelections] = useState<CleanupSelections>({});
  const entries = useMemo(() => scope === 'all'
    ? props.entries
    : props.entries.filter(({ rule }) => scopeForRule(rule) === scope), [scope, props.entries]);
  const selectedIds = useMemo(() => scopeSelection(scope, entries, summary, selections),
    [scope, entries, summary, selections]);

  return <CleanupWorkspace
    key={scope}
    {...props}
    entries={entries}
    selectedIds={selectedIds}
    setSelectedIds={(ids) => setSelections((prev) => ({ ...prev, [scope]: { ids, summary } }))}
  />;
};

const CleanupWorkspace: React.FC<Props & {
  selectedIds: Set<string>;
  setSelectedIds: (ids: Set<string>) => void;
}> = ({
  visible,
  scope,
  onScopeChange,
  selectedIds,
  setSelectedIds,
  requestedRule,
  onRuleOpened,
  lang,
  entries,
  summary,
  inventory,
  recommendedBytes,
  scanning,
  onScan,
  onEntriesUpdated,
  onExecuted,
  onSystemTaskDone,
}) => {
  const { active: activeMaintenance, run: runMaintenance } = useMaintenance();
  const styles = useStyles();
  const manual = scope !== 'all';
  const [search, setSearch] = useState('');
  const deferredSearch = React.useDeferredValue(search);
  const [groupFilter, setGroupFilter] = useState<string>('ALL');
  const [listFilter, setListFilter] = useState<'all' | 'matches' | 'recommended' | 'selected'>('all');
  const [compactOverview, setCompactOverview] = useState(false);
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customRoot, setCustomRoot] = useState('');
  const [customQueries, setCustomQueries] = useState('*.log, *.tmp');
  const [customExcluded, setCustomExcluded] = useState('');
  const [customLevel, setCustomLevel] = useState<number>(2);
  const [customTesting, setCustomTesting] = useState(false);
  const [customSaving, setCustomSaving] = useState(false);
  const [customPreview, setCustomPreview] = useState<CleanupScanResult | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<CleanupScanResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const previewRequest = useRef<AbortController | null>(null);
  const selectionRevision = useRef(0);
  const [cleanupPhase, setCleanupPhase] = useState<'preview' | 'simulate' | 'execute' | null>(null);
  const [taskRunning, setTaskRunning] = useState<string | null>(null);
  const [pendingSysTask, setPendingSysTask] = useState<string | null>(null);
  const [taskNotice, setTaskNotice] = useState<string | null>(null);
  const [lockBusyKey, setLockBusyKey] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<CleanupReview | null>(null);
  const [acknowledgedPlan, setAcknowledgedPlan] = useState<string | null>(null);
  const archiveSelected = selectedIds.has(ARCHIVE_RULE);
  const archivePlan = !!confirmation && (confirmation.requires_archive_ack || archiveSelected);
  const needsAck = archivePlan && (!confirmation?.plan_id || confirmation.plan_id !== acknowledgedPlan);
  const [reviewGuard] = useState(() => createCleanupReviewGuard((planId) => {
    // The server also expires unclaimed plans. A lost discard response must
    // not revive a plan or interrupt the next mode.
    void api.discardCleanupReview(planId).catch(() => {});
  }));
  const [lastResult, setLastResult] = useState<{
    report: CleanupExecutionReport;
    diskChange: ReturnType<typeof measureSystemDiskChange>;
  } | null>(null);
  const lastReport = lastResult?.report;
  const change = lastResult?.diskChange;
  const [reportOpen, setReportOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyWarning = lastReport?.history_saved === false && !lastReport.dry_run
    ? (lang === 'zh' ? '清理历史保存失败。本次执行结果仍然有效。'
      : 'Could not save cleanup history. This does not affect the results of this run.') : null;
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  React.useLayoutEffect(() => {
    setConfirmation(null);
    setAcknowledgedPlan(null);
    return reviewGuard.invalidate;
  }, [reviewGuard, visible, requestedRule, entries, summary, selectedIds, scanning, activeMaintenance]);

  useEffect(() => {
    selectionRevision.current += 1;
    setPreviewItem(null);
    setPreviewLoading(false);
    setActiveId((id) => entries.some((entry) => entry.rule.id === id) ? id : null);
    return () => previewRequest.current?.abort();
  }, [entries]);

  const groups = useMemo(() => {
    const map = new Map<string, string>();
    entries.forEach((e) => {
      const key = e.rule.group.zh;
      if (!map.has(key)) map.set(key, pickText(e.rule.group, lang));
    });
    return Array.from(map.entries());
  }, [entries, lang]);

  const matches = useMemo(() => entries.filter((entry) =>
    entry.scanned && entry.rule.cleanable_count > 0 && isCleanupRule(entry.rule)), [entries]);
  const selectedEntries = useMemo(
    () => entries.filter((e) => selectedIds.has(e.rule.id) && canSelectRule(e, scope, summary)),
    [entries, selectedIds, scope, summary]
  );
  const recommended = useMemo(() => entries.filter((e) => isRecommendedRule(e.rule)), [entries]);
  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const source = listFilter === 'selected' ? selectedEntries
      : listFilter === 'recommended' ? recommended
      : listFilter === 'matches' && summary ? matches : entries;
    const result = source.filter((e) => {
      if (groupFilter !== 'ALL' && e.rule.group.zh !== groupFilter) return false;
      if (!q) return true;
      return (
        e.rule.id.toLowerCase().includes(q) ||
        e.rule.name.zh.toLowerCase().includes(q) ||
        e.rule.name.en.toLowerCase().includes(q) ||
        e.rule.description.zh.toLowerCase().includes(q) ||
        e.rule.description.en.toLowerCase().includes(q)
      );
    });
    return summary ? result.sort((a, b) => b.rule.cleanable_bytes - a.rule.cleanable_bytes)
      : result.sort((a, b) => Number(isRecommendedRule(b.rule)) - Number(isRecommendedRule(a.rule)));
  }, [entries, groupFilter, deferredSearch, selectedEntries, recommended, matches, listFilter, summary]);

  const activeEntry = useMemo(() => {
    if (previewItem && previewItem.id === activeId) return previewItem;
    return entries.find((e) => e.rule.id === activeId)?.rule || null;
  }, [entries, activeId, previewItem]);

  const selectedBytes = useMemo(
    () => calculateSelectedBytes(selectedEntries, summary),
    [selectedEntries, summary]
  );
  const pendingScan = lang === 'zh' ? '待扫描' : 'Pending scan';
  const selectedLabel = selectedBytes === null ? pendingScan : formatBytes(selectedBytes);
  const cautionCount = selectedEntries.filter((e) => e.rule.level === 1).length;
  const highRiskCount = selectedEntries.filter((e) => e.rule.level === 0).length;
  const activeRule = entries.find((e) => e.rule.id === activeId);
  const readOnly = activeEntry && isReadOnlyRule(activeEntry);
  const activeSelected = activeRule && selectedEntries.includes(activeRule);
  const hiddenSelection = selectedEntries.filter((e) => !filtered.includes(e)).length;
  const deltaLabel = change
    ? `${change.delta > 0 ? '+' : change.delta < 0 ? '−' : ''}${formatBytes(Math.abs(change.delta))}`
    : (lang === 'zh' ? '无法测量' : 'Unavailable');

  const failedCount = lastReport?.outcomes.reduce((count, row) => count + row.failed_files, 0) ?? 0;
  const zh = lang === 'zh';
  const labels = {
    all: {
      scan: zh ? '扫描全部规则' : 'Scan all rules',
      search: zh ? '搜索清理规则…' : 'Search cleanup rules…',
      review: zh ? '核对本次清理' : 'Review Cleanup',
    },
    developer: {
      scan: zh ? '扫描开发缓存' : 'Scan developer caches',
      search: zh ? '搜索开发工具…' : 'Search tools…',
      review: zh ? '核对开发缓存清理' : 'Review developer cache cleanup',
    },
    apps: {
      scan: zh ? '扫描应用缓存与安装包' : 'Scan app caches and installers',
      search: zh ? '搜索应用…' : 'Search apps…',
      review: zh ? '核对应用深度清理' : 'Review deep app cleanup',
    },
  }[scope];
  const pending = manual && !summary;
  const busy = scanning || cleanupPhase !== null;
  const listOptions = [
    { key: 'all', label: zh ? '全部' : 'All', count: entries.length, show: true },
    { key: 'matches', label: zh ? '有候选' : 'Matched', count: matches.length, show: !!summary },
    { key: 'recommended', label: zh ? '推荐' : 'Recommended', count: recommended.length, show: !manual },
    { key: 'selected', label: zh ? '已选' : 'Selected', count: selectedEntries.length, show: true },
  ] as const;
  const compactDetails = !!activeEntry || compactOverview;
  const dismissDetails = () => {
    selectionRevision.current += 1;
    previewRequest.current?.abort();
    setPreviewItem(null);
    setPreviewLoading(false);
    setActiveId(null);
    setCompactOverview(false);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds(toggleCleanupRule(selectedIds, id));
  };

  const applyPreset = (mode: 'recommended' | 'standard' | 'none') => {
    const next = new Set<string>();
    if (!manual && mode !== 'none') {
      entries.forEach((e) => {
        if (!isCleanupRule(e.rule) || e.rule.id === ARCHIVE_RULE) return;
        if (mode === 'recommended' && isRecommendedRule(e.rule)) next.add(e.rule.id);
        if (mode === 'standard' && e.rule.level >= 2) next.add(e.rule.id);
      });
    }
    setSelectedIds(next);
  };

  const handleSelectRow = React.useCallback(async (entry: CleanupRuleEntry) => {
    selectionRevision.current += 1;
    previewRequest.current?.abort();
    setPreviewItem(null);
    setPreviewLoading(false);
    setActiveId(entry.rule.id);
    if (entry.scanned && isReadOnlyRule(entry.rule) && entry.rule.system_task_hint) return;
    // Allow a read-only preview from Space changes before a scoped scan.
    // A single preview never enables the manual checkboxes.
    if (manual ? !summary : !entry.scanned || entry.rule.preview_files.length === 0) {
      const controller = new AbortController();
      previewRequest.current = controller;
      setPreviewLoading(true);
      try {
        const res = await api.previewCleanup(entry.rule.id, controller.signal);
        if (!controller.signal.aborted) setPreviewItem(res);
      } catch (e) {
        if (!controller.signal.aborted) setErrorMsg(String(e));
      } finally {
        if (previewRequest.current === controller) {
          previewRequest.current = null;
          setPreviewLoading(false);
        }
      }
    }
  }, [manual, summary]);

  const requestedRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!visible || !requestedRule) return;
    // Reveal the associated rule without changing the user's checkbox selection.
    setSearch('');
    setGroupFilter('ALL');
    setListFilter('all');
    setCompactOverview(false);
    if (deferredSearch || groupFilter !== 'ALL' || listFilter !== 'all') return;
    const entry = entries.find(({ rule }) => rule.id === requestedRule);
    if (!entry && manual) {
      onScopeChange('all');
      return;
    }
    if (entry) {
      requestedRow.current?.scrollIntoView({ block: 'nearest' });
      void handleSelectRow(entry);
    } else {
      setErrorMsg(lang === 'zh' ? '关联的规则已不可用，请重新扫描。' : 'The related rule is no longer available. Scan again.');
    }
    onRuleOpened?.(null);
  }, [visible, requestedRule, deferredSearch, groupFilter, entries, handleSelectRow, lang, onRuleOpened,
    manual, onScopeChange, listFilter]);

  const runCleanup = async (action: 'preview' | 'simulate' | 'execute') => {
    const ids = selectedEntries.map(({ rule }) => rule.id);
    const planId = confirmation?.plan_id;
    if (!visible || scanning || cleanupPhase || ids.length === 0) return;
    if (action === 'execute' && (needsAck || !planId || !reviewGuard.consume(planId))) return;
    setCleanupPhase(action);
    setErrorMsg(null);
    setTaskNotice(null);
    try {
      if (action === 'preview') {
        const review = await reviewGuard.request(ids, (ruleIds) => api.reviewCleanup(ruleIds, scope));
        if (review === undefined) return;
        if (!review) {
          setErrorMsg(lang === 'zh' ? '所选规则已不可用，请刷新后重试。' : 'The selected rules are unavailable. Refresh and try again.');
        } else {
          setAcknowledgedPlan(null);
          setConfirmation(review);
        }
      } else if (action === 'execute' && planId) {
        const { report, system, before_disk: before } = await api.confirmCleanup(planId, archivePlan);
        previewRequest.current?.abort();
        selectionRevision.current += 1;
        setPreviewItem(null);
        setLastResult({ report, diskChange: measureSystemDiskChange(before, system.system_disk) });
        setReportOpen(true);
        await onExecuted(system);
      } else {
        const { report } = await api.simulateCleanup(ids, scope);
        setLastResult({ report, diskChange: null });
        setReportOpen(true);
      }
    } catch (e) {
      setErrorMsg(action === 'execute' && e instanceof ApiError && e.status === 409
        ? (lang === 'zh' ? '这份清理计划已失效，请重新核对后再执行。' : 'This cleanup plan is no longer available. Review the selected rules again.')
        : String(e));
    } finally {
      setCleanupPhase(null);
      if (action === 'execute') setConfirmation(null);
    }
  };

  const dismissConfirmation = () => {
    reviewGuard.invalidate();
    setConfirmation(null);
  };

  const handleRunSystemTask = async (taskId: string) => {
    if (manual) return;
    setPendingSysTask(null);
    setTaskRunning(taskId);
    setErrorMsg(null);
    setTaskNotice(null);
    try {
      const result = await runMaintenance({ kind: 'system_task', task_id: taskId }, sysTaskDescription(taskId).title);
      if (!result) return;
      const { outcome, system } = result;
      setTaskNotice(outcome.output || (lang === 'zh' ? '系统任务执行完成' : 'Task completed'));
      if (onSystemTaskDone) {
        await onSystemTaskDone(system);
      } else {
        await onScan();
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setTaskRunning(null);
    }
  };

  const handleInspectLocks = async (filePath: string) => {
    if (!activeEntry) return;
    const revision = selectionRevision.current;
    setLockBusyKey(filePath);
    setErrorMsg(null);
    try {
      const { processes } = await api.inspectFileLocks(filePath);
      if (revision !== selectionRevision.current) return;
      setPreviewItem((prev) => {
        const current = prev?.id === activeEntry.id ? prev : activeEntry;
        return {
          ...current,
          preview_files: current.preview_files.map((pf) =>
            pf.path === filePath
              ? {
                  ...pf,
                  locking_processes: processes,
                  reason:
                    processes.length > 0
                      ? `${lang === 'zh' ? '被进程占用' : 'Locked by'}: ${processes
                          .map((p) => `${p.app_name} (PID ${p.pid})`)
                          .join(', ')}`
                      : lang === 'zh'
                      ? '未检测到用户态句柄锁定（可能由内核或短期句柄占用）'
                      : pf.reason,
                }
              : pf
          ),
        };
      });
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLockBusyKey(null);
    }
  };

  const handleKillLockPid = async (path: string, pid: number, startTime: string, appName: string) => {
    const revision = selectionRevision.current;
    setLockBusyKey(`pid:${pid}`);
    setErrorMsg(null);
    try {
      await api.terminateLockingProcess(path, pid, startTime);
      setTaskNotice(
        lang === 'zh'
          ? `已结束占用进程 ${appName} (PID ${pid})，正在刷新文件状态...`
          : `Terminated ${appName} (PID ${pid}), refreshing file preview...`
      );
      if (activeId) {
        const refreshed = await api.previewCleanup(activeId);
        if (revision === selectionRevision.current) setPreviewItem(refreshed);
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLockBusyKey(null);
    }
  };

  const sysTaskDescription = (taskId: string | null): { title: string; body: string } => {
    switch (taskId) {
      case 'component_cleanup':
        return {
          title: lang === 'zh' ? '确认执行 DISM 组件存储清理？' : 'Confirm DISM Component Cleanup',
          body:
            lang === 'zh'
              ? '此操作将调用原生 Dism.exe (/StartComponentCleanup) 永久清除已被取代的历史 WinSxS 系统更新备份，执行后旧系统补丁将无法回退。是否继续？'
              : 'This runs DISM /StartComponentCleanup and permanently removes superseded WinSxS component backups. Older updates cannot be uninstalled afterward.',
        };
      case 'compact_os_enable':
        return {
          title: lang === 'zh' ? '确认启用 CompactOS 系统压缩？' : 'Confirm Enable CompactOS',
          body:
            lang === 'zh'
              ? '启用 CompactOS 将对 Windows 系统核心二进制文件执行压缩（耗时数分钟），以节省系统盘空间。确定继续吗？'
              : 'Enabling CompactOS compresses OS binaries to save drive space and may take several minutes. Continue?',
        };
      case 'compact_os_disable':
        return {
          title: lang === 'zh' ? '确认关闭 CompactOS 压缩？' : 'Confirm Disable CompactOS',
          body:
            lang === 'zh'
              ? '关闭 CompactOS 将解压缩 Windows 系统核心文件，并会额外占用数 GB 系统盘空间。确定继续吗？'
              : 'Disabling CompactOS decompresses OS binaries and increases disk usage by several GB. Continue?',
        };
      case 'restore_point_cleanup':
        return {
          title: lang === 'zh' ? '确认删除最旧系统还原点？' : 'Confirm Delete Oldest Restore Point',
          body:
            lang === 'zh'
              ? '此操作将调用 vssadmin 删除系统盘最旧的卷影复制还原点以释放磁盘空间，删除后该还原点不可恢复。确定继续吗？'
              : 'This runs vssadmin to permanently delete the oldest VSS shadow copy restore point on the system drive. Continue?',
        };
      case 'driver_cleanup':
        return {
          title: lang === 'zh' ? '确认卸载过期重复驱动包？' : 'Confirm Outdated Driver Removal',
          body:
            lang === 'zh'
              ? '将调用 pnputil 安全移除已被同厂商新版本（且硬件 ID 完全覆盖）取代的旧版驱动包；当前正在使用的驱动保持不变。确定继续吗？'
              : 'Safely delete superseded duplicate driver packages via pnputil while keeping active drivers?',
        };
      default:
        return { title: '', body: '' };
    }
  };

  const ruleBadge = (rule: CleanupScanResult) => {
    if (isReadOnlyRule(rule)) return (
      <Badge size="small" appearance="tint" color="informative">{zh ? '只读' : 'Read-only'}</Badge>
    );
    const lv = rule.level;
    if (lv === 3)
      return (
        <Badge size="small" appearance="tint" color="success">
          {lang === 'zh' ? 'L3 建议清理' : 'L3 Recommended'}
        </Badge>
      );
    if (lv === 2)
      return (
        <Badge size="small" appearance="tint" color="informative">
          {lang === 'zh' ? 'L2 可清理' : 'L2 Optional'}
        </Badge>
      );
    if (lv === 1)
      return (
        <Badge size="small" appearance="tint" color="warning">
          {lang === 'zh' ? 'L1 谨慎' : 'L1 Caution'}
        </Badge>
      );
    return (
      <Badge size="small" appearance="filled" color="danger">
        {lang === 'zh' ? 'L0 高危专家' : 'L0 Expert'}
      </Badge>
    );
  };

  return (
    <div className={styles.root}>
      <div className={styles.scope}>
        <TabList selectedValue={scope} style={{ flexWrap: 'wrap' }}
          aria-label={zh ? '清理范围' : 'Cleanup scope'}
          onTabSelect={(_, { value }) => {
            if (value === 'all' || value === 'developer' || value === 'apps') onScopeChange(value);
          }}>
          <Tab value="all" disabled={busy} icon={<Broom24Regular />}>
            {zh ? '常规清理' : 'General cleanup'}
          </Tab>
          <Tab value="developer" disabled={busy} icon={<Code20Regular />}>
            {zh ? '开发环境' : 'Developer tools'}
          </Tab>
          <Tab value="apps" disabled={busy} icon={<Apps20Regular />}>
            {zh ? '应用深度清理' : 'Deep app cleanup'}
          </Tab>
        </TabList>
        <div className={styles.line}>
          <Button disabled={busy} icon={<History20Regular />} onClick={() => setHistoryOpen(true)}>
            {zh ? '清理历史' : 'Cleanup history'}
          </Button>
          <Button appearance="primary" disabled={busy} icon={scanning ? <Spinner size="tiny" /> : <Search20Regular />}
            onClick={() => void onScan()}>
            {scanning ? (zh ? '正在扫描…' : 'Scanning…') : labels.scan}
          </Button>
        </div>
      </div>
      <CleanupHistoryDialog lang={lang} open={visible && historyOpen} onClose={() => setHistoryOpen(false)} />
      {taskNotice && (
        <MessageBar intent="success">
          <MessageBarBody><Text style={{ whiteSpace: 'pre-wrap' }}>{taskNotice}</Text></MessageBarBody>
        </MessageBar>
      )}
      {errorMsg && (
        <MessageBar intent="error">
          <MessageBarBody>{errorMsg}</MessageBarBody>
        </MessageBar>
      )}
      {lastReport && (
        <MessageBar intent={historyWarning || failedCount > 0 || (!lastReport.dry_run && lastReport.total_skipped_files > 0) ? 'warning' : lastReport.dry_run ? 'info' : 'success'}>
          <MessageBarBody>
            <MessageBarTitle>
              {lastReport.dry_run
                ? (lang === 'zh' ? '模拟结果' : 'Simulation results')
                : (lang === 'zh' ? '清理结果' : 'Cleanup results')}
            </MessageBarTitle>
            {lang === 'zh'
              ? `${lastReport.dry_run ? '预计处理' : '已处理'} ${lastReport.total_deleted_files} 项 (${formatBytes(lastReport.total_deleted_bytes)}) · 跳过 ${lastReport.total_skipped_files} 项 · 失败 ${failedCount} 项`
              : `${lastReport.total_deleted_files} ${lastReport.dry_run ? 'planned' : 'processed'} (${formatBytes(lastReport.total_deleted_bytes)}) · ${lastReport.total_skipped_files} skipped · ${failedCount} failed`}
            {!lastReport.dry_run && (lang === 'zh'
              ? ` · 系统盘可用空间变化 ${deltaLabel}`
              : ` · System drive free space change ${deltaLabel}`)}
            <Button size="small" appearance="subtle" onClick={() => setReportOpen(true)}>
              {lang === 'zh' ? '查看明细' : 'View Details'}
            </Button>
            {historyWarning && <Text block>{historyWarning}</Text>}
          </MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.split}>
        <div className={mergeClasses(styles.card, compactDetails && styles.compactHidden)}>
          <div className={styles.filters}>
            <Input contentBefore={<Search20Regular />} aria-label={labels.search} placeholder={labels.search}
              style={{ flex: '1 1 150px', minWidth: 0 }} value={search}
              onChange={(_, d) => setSearch(d.value)} />
            {!manual && <>
              <Select aria-label={zh ? '按分类筛选' : 'Filter by category'} value={groupFilter}
                style={{ maxWidth: '48%' }} onChange={(_, d) => setGroupFilter(d.value)}>
                <option value="ALL">{zh ? '全部分类' : 'All categories'}</option>
                {groups.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </Select>
              <Tooltip content={zh ? '新建自定义规则' : 'Create custom rule'} relationship="label">
                <Button disabled={busy} icon={<Add20Regular />} aria-label={zh ? '自定义规则' : 'Custom rule'}
                  onClick={() => {
                    setCustomPreview(null);
                    setCustomError(null);
                    setCustomModalOpen(true);
                  }} />
              </Tooltip>
            </>}
            <div className={styles.filterTabs} role="group" aria-label={zh ? '筛选规则' : 'Filter rules'}>
              {listOptions.filter((option) => option.show).map(({ key, label, count }) => {
                const chosen = (listFilter === 'matches' && !summary ? 'all' : listFilter) === key;
                return (
                  <Button size="small" key={key} aria-pressed={chosen} appearance="subtle"
                    style={chosen ? { color: tokens.colorBrandForeground1, backgroundColor: tokens.colorBrandBackground2 } : undefined}
                    onClick={() => setListFilter(key)}>{label} {count}</Button>
                );
              })}
              <span className={styles.compactToggle} style={{ marginLeft: 'auto' }}>
                <Button size="small" onClick={() => setCompactOverview(true)}>
                  {zh ? (manual ? '清理概览' : '快速勾选') : (manual ? 'Overview' : 'Presets')}
                </Button>
              </span>
              {pending && <Text className={styles.faint} size={200}>
                {zh ? '扫描后手动勾选' : 'Scan to enable selection'}
              </Text>}
            </div>
          </div>
          <div className={styles.listScroll} key={listFilter + ':' + groupFilter + ':' + deferredSearch}>
            {!filtered.length && (
              <div className={styles.empty}>
                <Text block>{manual && entries.length === 0
                  ? (zh ? '当前范围没有适用的规则，可重新扫描。' : 'No applicable rules. Try scanning again.')
                  : (zh ? '没有与当前筛选条件匹配的规则。' : 'No rules match the current filters.')}</Text>
                {(listFilter !== 'all' || groupFilter !== 'ALL' || search) &&
                  <Button size="small" appearance="subtle" onClick={() => {
                    setListFilter('all');
                    setGroupFilter('ALL');
                    setSearch('');
                  }}>{zh ? '清除筛选' : 'Clear filters'}</Button>}
              </div>
            )}
            {filtered.map((entry) => {
              const r = entry.rule;
              const inventoryOnly = isReadOnlyRule(r);
              const selectable = canSelectRule(entry, scope, summary);
              const active = activeId === r.id;
              const measured = entry.scanned && !pending;
              const skipped = r.skipped_locked_count + r.skipped_protected_count;
              const name = pickText(r.name, lang);
              return (
                <div key={r.id} ref={r.id === requestedRule ? requestedRow : undefined}
                  className={mergeClasses(styles.row, active && styles.rowActive)}>
                  {inventoryOnly
                    ? <ShieldLock16Regular aria-hidden style={{ margin: 8, color: tokens.colorNeutralForeground2 }} />
                    : <Checkbox aria-label={name} disabled={busy || !selectable}
                        checked={selectable && selectedIds.has(r.id)} onChange={() => toggleSelect(r.id)} />}
                  <button type="button" className={styles.rowButton} aria-pressed={active} title={name}
                    onClick={() => void handleSelectRow(entry)}>
                    <span className={styles.rowBody}>
                      <Text weight="semibold" truncate wrap={false}>{name}</Text>
                      <span className={styles.rowInfo}>
                        {ruleBadge(r)}
                        {r.source === 'custom' && <Badge size="small" appearance="outline" color="informative">
                          {zh ? '自定义' : 'Custom'}
                        </Badge>}
                        <Text size={200} truncate wrap={false}>
                          {inventoryOnly ? (zh ? '保留安装缓存' : 'Installer cache kept')
                            : r.is_system_task ? (zh ? '系统任务' : 'System task')
                            : measured ? (zh ? r.cleanable_count.toLocaleString() + ' 个文件'
                              : r.cleanable_count.toLocaleString() + (r.cleanable_count === 1 ? ' file' : ' files'))
                            : pickText(r.group, lang)}
                          {!inventoryOnly && measured && skipped > 0 && (zh ? ' · 跳过 ' + skipped : ' · Skipped ' + skipped)}
                        </Text>
                      </span>
                    </span>
                    <span className={styles.rowEnd}>
                      {!inventoryOnly && measured && <Text weight="semibold" className={r.cleanable_bytes ? styles.accented : styles.faint}>
                        {formatBytes(r.cleanable_bytes)}
                      </Text>}
                      <ChevronRight16Regular />
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className={mergeClasses(styles.card, styles.drawer, !compactDetails && styles.compactHidden)}
          key={activeEntry?.id ?? 'overview'}>
          {activeEntry ? <>
            <div className={styles.back}>
              <Button appearance="subtle" size="small" icon={<ArrowLeft20Regular />} onClick={dismissDetails}>
                {zh ? '返回' : 'Back'}
              </Button>
              <Text size={200} className={styles.faint}>{activeEntry.id}</Text>
              {activeEntry.source === 'win11-modern' && <Badge size="small" appearance="outline">Win11</Badge>}
              {activeEntry.source === 'custom' && <Badge size="small" appearance="outline">{zh ? '自定义' : 'Custom'}</Badge>}
              <span style={{ marginLeft: 'auto' }}>{ruleBadge(activeEntry)}</span>
              {!readOnly && activeRule && canSelectRule(activeRule, scope, summary) && (
                <Button size="small" disabled={busy} aria-pressed={activeSelected}
                  onClick={() => toggleSelect(activeEntry.id)}>
                  {activeSelected ? (zh ? '取消勾选' : 'Deselect') : (zh ? '勾选此项' : 'Select rule')}
                </Button>
              )}
            </div>
            <div className={styles.drawerBody}>
              {activeEntry.id === ARCHIVE_RULE && <MessageBar intent="warning">
                <MessageBarBody>{zh ? '会话归档只能单独处理。勾选此项会取消其他选择，删除后无法从清理历史恢复。'
                  : 'Archives must be reviewed alone. Selecting this rule clears other selections. Deleted conversations cannot be recovered from cleanup history.'}</MessageBarBody>
              </MessageBar>}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <Text size={400} weight="bold">
                  {pickText(activeEntry.name, lang)}
                </Text>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {!manual && activeEntry.source === 'custom' && (
                    <Button
                      size="small"
                      appearance="subtle"
                      onClick={async () => {
                        try {
                          const res = await api.deleteCustomRule(activeEntry.id);
                          onEntriesUpdated?.(res.items);
                          dismissDetails();
                          setTaskNotice(
                            lang === 'zh'
                              ? `已删除自定义规则：${pickText(activeEntry.name, lang)}`
                              : `Deleted custom rule: ${pickText(activeEntry.name, lang)}`
                          );
                        } catch (err) {
                          setErrorMsg(String(err));
                        }
                      }}
                    >
                      {lang === 'zh' ? '删除自定义规则' : 'Delete Custom Rule'}
                    </Button>
                  )}
                </div>
              </div>
              <Text size={200} style={{ color: tokens.colorNeutralForeground2 }}>
                {pickText(activeEntry.description, lang)}
              </Text>
              {activeEntry.warning && (
                <MessageBar intent="warning" style={{ flexShrink: 0 }}>
                  <MessageBarBody>
                    {pickText(activeEntry.warning, lang)}
                  </MessageBarBody>
                </MessageBar>
              )}
              {!manual && activeEntry.system_task_hint && (
                <MessageBar intent="info" style={{ flexShrink: 0 }}>
                  <MessageBarBody>
                    {pickText(activeEntry.system_task_hint, lang)}
                  </MessageBarBody>
                </MessageBar>
              )}

              {!readOnly && !manual && activeEntry.system_task_proc && (
                <div>
                  <div className={styles.line}>
                    {activeEntry.system_task_proc === 'BuiltinComponentCleanup' && (
                      <Button
                        size="small"
                        appearance="primary"
                        icon={taskRunning === 'component_cleanup' ? <Spinner size="tiny" /> : <PlayRegular />}
                        disabled={Boolean(activeMaintenance)}
                        onClick={() => setPendingSysTask('component_cleanup')}
                      >
                        {lang === 'zh' ? '执行 DISM 组件存储清理' : 'Run DISM /StartComponentCleanup'}
                      </Button>
                    )}
                    {activeEntry.system_task_proc === 'BuiltinCompactOs' && (
                      <>
                        <Button
                          size="small"
                          appearance="primary"
                          icon={taskRunning === 'compact_os_enable' ? <Spinner size="tiny" /> : <PlayRegular />}
                          disabled={Boolean(activeMaintenance)}
                          onClick={() => setPendingSysTask('compact_os_enable')}
                        >
                          {lang === 'zh' ? '启用 CompactOS 系统压缩' : 'Enable CompactOS'}
                        </Button>
                        <Button
                          size="small"
                          appearance="outline"
                          disabled={Boolean(activeMaintenance)}
                          onClick={() => setPendingSysTask('compact_os_disable')}
                        >
                          {lang === 'zh' ? '关闭 CompactOS 压缩' : 'Disable CompactOS'}
                        </Button>
                      </>
                    )}
                    {activeEntry.system_task_proc === 'BuiltinRestorePointCleanup' && (
                      <Button
                        size="small"
                        appearance="primary"
                        icon={taskRunning === 'restore_point_cleanup' ? <Spinner size="tiny" /> : <PlayRegular />}
                        disabled={Boolean(activeMaintenance)}
                        onClick={() => setPendingSysTask('restore_point_cleanup')}
                      >
                        {lang === 'zh' ? '删除最旧系统还原点 (VSS)' : 'Delete Oldest Restore Point'}
                      </Button>
                    )}
                    {activeEntry.system_task_proc === 'BuiltinDriverCleanup' && (
                      <Button
                        size="small"
                        appearance="primary"
                        icon={taskRunning === 'driver_cleanup' ? <Spinner size="tiny" /> : <PlayRegular />}
                        disabled={Boolean(activeMaintenance)}
                        onClick={() => setPendingSysTask('driver_cleanup')}
                      >
                        {lang === 'zh' ? '一键卸载全部过期重复驱动' : 'Clean Outdated Drivers'}
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {readOnly ? (
                previewLoading && <Spinner label={zh ? '正在读取安装缓存…' : 'Reading installer cache…'} />
              ) : pending && !previewItem && !previewLoading ? (
                <Text size={200} className={styles.faint}>
                  {zh ? '点击规则可单独预览。扫描当前范围后可手动勾选。' : 'Open a rule to preview it. Scan this tab to enable selection.'}
                </Text>
              ) : (
              <div className={styles.section}>
                {!previewLoading && <div className={styles.line}>
                  <Text size={200} weight="semibold" className={styles.accented}>
                    {zh ? '可清理' : 'Eligible'} {formatBytes(activeEntry.cleanable_bytes)} ({activeEntry.cleanable_count})
                  </Text>
                  {activeEntry.skipped_locked_count > 0 && <Text size={200}>
                    {zh ? '占用跳过' : 'Locked'} {formatBytes(activeEntry.skipped_locked_bytes)} ({activeEntry.skipped_locked_count})
                  </Text>}
                  {activeEntry.skipped_protected_count > 0 && <Text size={200}>
                    {zh ? '受保护' : 'Protected'} {formatBytes(activeEntry.skipped_protected_bytes)} ({activeEntry.skipped_protected_count})
                  </Text>}
                </div>}
                <Text weight="semibold">{zh ? '文件预览' : 'File preview'}
                  <Text size={200} className={styles.faint}>{zh ? ' · 最大的 100 个文件' : ' · Top 100 by size'}</Text>
                </Text>
                {previewLoading ? (
                  <Spinner label={lang === 'zh' ? '正在分析文件权限与占用...' : 'Analyzing files...'} />
                ) : activeEntry.preview_files.length === 0 ? (
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    {lang === 'zh'
                      ? '暂无可展示的文件明细（目录为空或尚未扫描）。'
                      : 'No matching files found for this rule.'}
                  </Text>
                ) : (
                  activeEntry.preview_files.map((f, idx) => (
                    <div key={`${f.path}-${idx}`} className={styles.fileRow}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          {f.status === 'Ready' && (
                            <CheckmarkCircle16Regular style={{ color: tokens.colorPaletteGreenForeground1 }} />
                          )}
                          {f.status === 'Locked' && (
                            <LockClosed16Regular style={{ color: tokens.colorPaletteDarkOrangeForeground1 }} />
                          )}
                          {f.status === 'Protected' && (
                            <ShieldLock16Regular style={{ color: tokens.colorPaletteRedForeground1 }} />
                          )}
                          <Text size={200} weight="semibold">
                            {zh ? { Ready: '可清理', Locked: '占用', Protected: '受保护' }[f.status] : f.status}
                          </Text>
                        </div>
                        <Text size={200} weight="semibold">
                          {formatBytes(f.size_bytes)}
                        </Text>
                      </div>
                      <details>
                        <summary className={styles.fileSummary} title={f.path}>
                          <Text size={200}>{f.path.split('\\').pop() || f.path}</Text>
                        </summary>
                        <Text size={200} className={styles.path}>{f.path}</Text>
                      </details>
                      {f.reason && (
                        <Text size={200} style={{ color: tokens.colorPaletteDarkOrangeForeground2 }}>
                          {f.reason}
                        </Text>
                      )}
                      {f.status === 'Locked' && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            flexWrap: 'wrap',
                            marginTop: '3px',
                          }}
                        >
                          {(!f.locking_processes || f.locking_processes.length === 0) && (
                            <Button
                              size="small"
                              appearance="subtle"
                              disabled={lockBusyKey === f.path}
                              onClick={() => void handleInspectLocks(f.path)}
                            >
                              {lockBusyKey === f.path
                                ? lang === 'zh'
                                  ? '检测占用中...'
                                  : 'Inspecting...'
                                : lang === 'zh'
                                ? '溯源占用进程'
                                : 'Inspect Lock PID'}
                            </Button>
                          )}
                          {f.locking_processes?.map((lp) => (
                            <div
                              key={lp.pid}
                              style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                            >
                              <Badge size="small" appearance="tint" color={lp.is_critical ? 'warning' : 'brand'}>
                                {lp.app_name} (PID {lp.pid})
                              </Badge>
                              {!manual && !lp.is_critical && (
                                <Button
                                  size="small"
                                  appearance="outline"
                                  disabled={lockBusyKey === `pid:${lp.pid}`}
                                  onClick={() => void handleKillLockPid(f.path, lp.pid, lp.process_start_time, lp.app_name)}
                                >
                                  {lockBusyKey === `pid:${lp.pid}`
                                    ? '...'
                                    : lang === 'zh'
                                    ? '结束进程'
                                    : 'Kill'}
                                </Button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
              )}
            </div>
          </> : <>
            <div className={styles.compactToggle}>
              <Button size="small" appearance="subtle" icon={<ArrowLeft20Regular />} onClick={dismissDetails}>
                {zh ? '返回规则' : 'Back to rules'}
              </Button>
            </div>
            <div className={styles.drawerBody}>
              <CleanupOverview entries={entries} selected={selectedEntries} scope={scope} lang={lang}
                summary={summary} recommendedBytes={recommendedBytes} busy={busy}
                inventory={inventory} visible={visible} onPreset={applyPreset} />
            </div>
          </>}
        </div>
      </div>

      <div className={styles.footer}>
        <div className={styles.stack} role="status">
          <div className={styles.line}>
            <Text weight="semibold">{zh ? '已勾选 ' + selectedEntries.length + ' 条' : selectedEntries.length + ' selected'}</Text>
            <Text weight="bold" size={400} className={styles.accented}>{selectedLabel}</Text>
            {highRiskCount > 0 && <Badge appearance="tint" color="danger">
              {zh ? '高风险' : 'High risk'} {highRiskCount}
            </Badge>}
            {cautionCount > 0 && <Badge appearance="tint" color="warning">
              {zh ? '谨慎' : 'Caution'} {cautionCount}
            </Badge>}
          </div>
          {hiddenSelection > 0 && <Text size={200} className={styles.muted}>
            {zh ? '当前筛选隐藏了 ' + hiddenSelection + ' 条已选规则' : hiddenSelection + ' selected rules hidden by filters'}
          </Text>}
          {archiveSelected && <Text size={200} weight="semibold" style={{ color: tokens.colorPaletteRedForeground1 }}>
            {zh ? '仅选中会话归档，删除后无法恢复' : 'Only conversation archives selected. Deletion is permanent.'}
          </Text>}
        </div>
        <div className={styles.line}>
          <Button appearance="subtle" size="small" disabled={busy || !selectedEntries.length} onClick={() => applyPreset('none')}>
            {zh ? '清空选择' : 'Clear selection'}
          </Button>
          <Button disabled={busy || !selectedEntries.length} onClick={() => void runCleanup('simulate')}>
            {cleanupPhase === 'simulate' ? (zh ? '正在模拟…' : 'Simulating…') : (zh ? '模拟清理' : 'Dry run')}
          </Button>
          <Button appearance={summary && selectedEntries.length ? 'primary' : 'outline'} icon={<Delete24Regular />}
            disabled={busy || !selectedEntries.length} onClick={() => void runCleanup('preview')}>
            {cleanupPhase === 'preview' ? (zh ? '正在准备…' : 'Preparing…') : (zh ? '核对清理' : 'Review cleanup')}
          </Button>
        </div>
      </div>

      <Dialog
        open={visible && confirmation !== null}
        onOpenChange={(_, d) => {
          if (!d.open && !cleanupPhase) dismissConfirmation();
        }}
      >
        <DialogSurface style={{ maxWidth: 720 }}>
          <DialogBody>
            <DialogTitle>
              {labels.review}
            </DialogTitle>
            <DialogContent>
              {confirmation && <CleanupDetails lang={lang} report={confirmation.report} confirming />}
              {archivePlan && <MessageBar intent="warning" style={{ marginTop: 12 }}>
                <MessageBarBody><Checkbox checked={!needsAck} disabled={cleanupPhase !== null}
                  onChange={(_, d) => setAcknowledgedPlan(d.checked === true ? confirmation?.plan_id ?? null : null)}
                  label={zh ? '我已核对会话归档，了解本次将永久删除选中的对话记录，无法恢复。'
                    : 'I reviewed the archives and understand that the listed conversations will be permanently deleted.'} />
                </MessageBarBody>
              </MessageBar>}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" disabled={cleanupPhase !== null} onClick={dismissConfirmation}>
                {lang === 'zh' ? '取消' : 'Cancel'}
              </Button>
              <Button
                appearance="primary"
                className={confirmation?.report.outcomes.some(({ actions }) => actions.permanent_delete.count || actions.remove_driver.count)
                  ? styles.destructive : undefined}
                disabled={needsAck || scanning || cleanupPhase !== null}
                icon={cleanupPhase === 'execute' ? <Spinner size="tiny" /> : undefined}
                onClick={() => void runCleanup('execute')}
              >
                {cleanupPhase === 'execute'
                  ? (lang === 'zh' ? '正在清理…' : 'Cleaning…')
                  : (lang === 'zh' ? '确认执行清理' : 'Confirm Cleanup')}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog open={visible && reportOpen} onOpenChange={(_, d) => setReportOpen(d.open)}>
        <DialogSurface style={{ maxWidth: 720 }}>
          <DialogBody>
            <DialogTitle>
              {lastReport?.dry_run
                ? (lang === 'zh' ? '模拟清理明细' : 'Simulation Details')
                : (lang === 'zh' ? '清理结果明细' : 'Cleanup Details')}
            </DialogTitle>
            <DialogContent>
              {lastReport && (
                <>
                  {historyWarning && <MessageBar intent="warning">
                    <MessageBarBody>{historyWarning}</MessageBarBody>
                  </MessageBar>}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
                    {!lastReport.dry_run && (
                      <Text>
                        {lang === 'zh' ? '系统盘可用空间变化' : 'System drive free space change'} · {deltaLabel}
                        {change && ` (${change.root} ${formatBytes(change.before)} → ${formatBytes(change.after)})`}
                      </Text>
                    )}
                    {lastReport.outcomes.some((row) => row.actions.recycle.count > 0) && (
                      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                        {zh ? '回收站文件仍占用空间，其他读写也会影响实测变化。'
                          : 'Files in the Recycle Bin still use space. Other disk activity can affect measured changes.'}
                      </Text>
                    )}
                  </div>
                  <CleanupDetails lang={lang} report={lastReport} />
                </>
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setReportOpen(false)}>
                {lang === 'zh' ? '关闭' : 'Close'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog
        open={visible && !manual && Boolean(pendingSysTask)}
        onOpenChange={(_, d) => {
          if (!d.open) setPendingSysTask(null);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{sysTaskDescription(pendingSysTask).title}</DialogTitle>
            <DialogContent>
              <Text>{sysTaskDescription(pendingSysTask).body}</Text>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setPendingSysTask(null)}>
                {lang === 'zh' ? '取消' : 'Cancel'}
              </Button>
              <Button
                appearance="primary"
                onClick={() => pendingSysTask && handleRunSystemTask(pendingSysTask)}
              >
                {lang === 'zh' ? '确认执行任务' : 'Confirm Task'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog open={visible && !manual && customModalOpen} onOpenChange={(_, d) => setCustomModalOpen(d.open)}>
        <DialogSurface style={{ maxWidth: 640 }}>
          <DialogBody>
            <DialogTitle>
              {lang === 'zh' ? '新建自定义清理规则' : 'Create Custom Cleanup Rule'}
            </DialogTitle>
            <DialogContent>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {customError && (
                  <MessageBar intent="error">
                    <MessageBarBody>{customError}</MessageBarBody>
                  </MessageBar>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <Text size={200} weight="semibold">
                    {lang === 'zh' ? '规则名称 *' : 'Rule Name *'}
                  </Text>
                  <Input
                    placeholder={lang === 'zh' ? '例如：我的构建缓存日志' : 'e.g. Build Temp Logs'}
                    value={customName}
                    onChange={(_, d) => setCustomName(d.value)}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <Text size={200} weight="semibold">
                    {lang === 'zh' ? '目标根目录 *（支持 %LOCALAPPDATA% 等环境变量）' : 'Target Root Path *'}
                  </Text>
                  <Input
                    placeholder={lang === 'zh' ? '例如：%LOCALAPPDATA%\\MyApp\\Logs 或 D:\\Builds\\Logs' : 'e.g. %LOCALAPPDATA%\\MyApp\\Logs'}
                    value={customRoot}
                    onChange={(_, d) => setCustomRoot(d.value)}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <Text size={200} weight="semibold">
                    {lang === 'zh' ? '匹配文件通配符（逗号分隔，留空则清理整个目标目录内容）' : 'File Queries (comma-separated, optional)'}
                  </Text>
                  <Input
                    placeholder="*.log, *.tmp, *.dmp"
                    value={customQueries}
                    onChange={(_, d) => setCustomQueries(d.value)}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <Text size={200} weight="semibold">
                    {lang === 'zh' ? '排除项（逗号分隔，可选）' : 'Excluded Patterns (optional)'}
                  </Text>
                  <Input
                    placeholder="latest.log, config.json"
                    value={customExcluded}
                    onChange={(_, d) => setCustomExcluded(d.value)}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Text size={200} weight="semibold">
                    {lang === 'zh' ? '安全等级' : 'Level'}
                  </Text>
                  {[3, 2, 1].map((lv) => (
                    <Button
                      key={lv}
                      size="small"
                      appearance={customLevel === lv ? 'primary' : 'outline'}
                      onClick={() => setCustomLevel(lv)}
                    >
                      {lv === 3 ? (zh ? 'L3 推荐' : 'L3 Recommended') : lv === 2 ? (zh ? 'L2 标准' : 'L2 Standard') : (zh ? 'L1 谨慎' : 'L1 Caution')}
                    </Button>
                  ))}
                </div>

                {customPreview && (
                  <div
                    style={{
                      padding: 10,
                      borderRadius: tokens.borderRadiusMedium,
                      backgroundColor: tokens.colorNeutralBackground3,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      maxHeight: 200,
                      overflowY: 'auto',
                    }}
                  >
                    <Text size={200} weight="semibold">
                      {lang === 'zh'
                        ? `Dry-Run 测试命中：${customPreview.cleanable_count} 个可清理文件 (${formatBytes(customPreview.cleanable_bytes)}) · 跳过占用 ${customPreview.skipped_locked_count} 个`
                        : `Dry-Run Matched: ${customPreview.cleanable_count} ready (${formatBytes(customPreview.cleanable_bytes)}), ${customPreview.skipped_locked_count} locked`}
                    </Text>
                    {customPreview.preview_files.slice(0, 15).map((pf) => (
                      <Text
                        key={pf.path}
                        size={100}
                        truncate
                        style={{ fontFamily: 'Consolas, monospace', color: tokens.colorNeutralForeground2 }}
                      >
                        [{pf.status}] {formatBytes(pf.size_bytes)} - {pf.path}
                      </Text>
                    ))}
                  </div>
                )}
              </div>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setCustomModalOpen(false)}>
                {lang === 'zh' ? '取消' : 'Cancel'}
              </Button>
              <Button
                appearance="outline"
                disabled={customTesting || !customName.trim() || !customRoot.trim()}
                onClick={async () => {
                  setCustomTesting(true);
                  setCustomError(null);
                  try {
                    const splitList = (s: string) =>
                      s
                        .split(',')
                        .map((x) => x.trim())
                        .filter(Boolean);
                    const res = await api.testCustomRule({
                      name_zh: customName,
                      root_path: customRoot,
                      queries: splitList(customQueries),
                      excluded: splitList(customExcluded),
                      level: customLevel,
                    });
                    setCustomPreview(res);
                  } catch (err) {
                    setCustomError(String(err));
                  } finally {
                    setCustomTesting(false);
                  }
                }}
              >
                {customTesting
                  ? lang === 'zh'
                    ? '测试中...'
                    : 'Testing...'
                  : lang === 'zh'
                  ? 'Dry-Run 测试扫描'
                  : 'Test (Dry-Run)'}
              </Button>
              <Button
                appearance="primary"
                disabled={customSaving || !customName.trim() || !customRoot.trim()}
                onClick={async () => {
                  setCustomSaving(true);
                  setCustomError(null);
                  try {
                    const splitList = (s: string) =>
                      s
                        .split(',')
                        .map((x) => x.trim())
                        .filter(Boolean);
                    const res = await api.saveCustomRule({
                      name_zh: customName,
                      root_path: customRoot,
                      queries: splitList(customQueries),
                      excluded: splitList(customExcluded),
                      level: customLevel,
                    });
                    onEntriesUpdated?.(res.items);
                    setActiveId(res.saved.id);
                    setPreviewItem(res.saved);
                    setCustomModalOpen(false);
                    setCustomName('');
                    setCustomRoot('');
                  } catch (err) {
                    setCustomError(String(err));
                  } finally {
                    setCustomSaving(false);
                  }
                }}
              >
                {customSaving
                  ? lang === 'zh'
                    ? '保存中...'
                    : 'Saving...'
                  : lang === 'zh'
                  ? '保存并启用规则'
                  : 'Save Rule'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
