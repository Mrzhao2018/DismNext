import {
  calculateSelectedBytes, canSelectRule, createCleanupReviewGuard, type CleanupSelections,
  isRecommendedRule, measureSystemDiskChange, scopeForRule, scopeSelection,
} from '../cleanupSelection';
import { useMaintenance } from '../MaintenanceJobs';
import { PackageInventoryButton } from './PackageInventoryButton';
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
  Spinner,
  Tab,
  TabList,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  Add20Regular,
  Apps20Regular,
  Broom24Regular,
  CheckmarkCircle16Regular,
  Code20Regular,
  Delete24Regular,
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
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    gap: '12px',
    overflowY: 'auto',
  },
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '10px',
    padding: '12px 16px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  toolbarLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
  },
  toolbarRight: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
  },
  pills: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    flexWrap: 'wrap',
  },
  scope: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: '16px',
    rowGap: '4px',
  },
  scopeInfo: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  empty: {
    padding: '16px',
    color: tokens.colorNeutralForeground3,
  },
  split: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) minmax(300px, 420px)',
    gap: '12px',
    flex: 1,
    minHeight: '230px',
    '@media (max-width: 1050px)': { gridTemplateColumns: 'minmax(0, 1fr) 42%' },
    '@media (max-width: 800px)': {
      gridTemplateColumns: 'minmax(0, 1fr)',
      gridTemplateRows: 'repeat(2, minmax(0, 1fr))',
      minHeight: '510px',
    },
  },
  listCard: {
    display: 'flex',
    flexDirection: 'column',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    overflow: 'hidden',
    minHeight: 0,
  },
  listScroll: {
    flex: 1,
    overflowY: 'auto',
    padding: '8px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '10px',
    padding: '8px 12px',
    borderRadius: tokens.borderRadiusMedium,
    cursor: 'pointer',
    border: '1px solid transparent',
    ':hover': {
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
  },
  rowActive: {
    backgroundColor: tokens.colorNeutralBackground1Selected,
    border: `1px solid ${tokens.colorBrandStroke1}`,
  },
  rowMain: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    minWidth: 0,
    flex: 1,
  },
  rowTitleWrap: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    flex: 1,
  },
  rowTitleLine: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    flexWrap: 'wrap',
  },
  rowMetrics: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexShrink: 0,
  },
  drawer: {
    display: 'flex',
    flexDirection: 'column',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    padding: '14px',
    gap: '10px',
    minHeight: 0,
    overflowY: 'auto',
  },
  fileList: {
    flex: 1,
    minHeight: '96px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    paddingRight: '4px',
  },
  fileRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: '3px',
    padding: '8px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  reviewList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    maxHeight: '52vh',
    overflowY: 'auto',
    marginTop: '10px',
    paddingRight: '4px',
  },
  reviewMetrics: {
    display: 'flex',
    flexWrap: 'wrap',
    columnGap: '12px',
    rowGap: '4px',
  },
  reviewErrors: {
    margin: 0,
    paddingLeft: '20px',
    overflowWrap: 'anywhere',
    color: tokens.colorPaletteRedForeground1,
  },
  footer: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '10px',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '10px 16px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
});

const CleanupDetails: React.FC<{
  lang: Lang;
  report: CleanupExecutionReport;
  confirming?: boolean;
}> = ({ lang, report, confirming = false }) => {
  const styles = useStyles();
  const zh = lang === 'zh';
  const labels = report.dry_run
    ? {
        permanent_delete: zh ? '将永久删除' : 'Permanently delete',
        recycle: zh ? '将移入回收站' : 'Move to Recycle Bin',
        remove_driver: zh ? '将卸载驱动包' : 'Remove driver packages',
      }
    : {
        permanent_delete: zh ? '已永久删除' : 'Permanently deleted',
        recycle: zh ? '已移入回收站' : 'Moved to Recycle Bin',
        remove_driver: zh ? '已卸载驱动包' : 'Driver packages removed',
      };
  const actionKinds = ['permanent_delete', 'recycle', 'remove_driver'] as const;

  return (
    <div className={styles.reviewList}>
      {report.outcomes.map((outcome) => (
        <div key={outcome.id} className={styles.fileRow}>
          <div className={styles.rowTitleLine}>
            <Text weight="semibold">{pickText(outcome.name, lang)}</Text>
            {confirming && outcome.level !== null && outcome.level <= 1 && (
              <Badge size="small" appearance="tint" color={outcome.level === 0 ? 'danger' : 'warning'}>
                {outcome.level === 0
                  ? (zh ? '高风险' : 'High risk')
                  : (zh ? '谨慎' : 'Caution')}
              </Badge>
            )}
          </div>
          {confirming && outcome.description && (
            <Text size={200}>{pickText(outcome.description, lang)}</Text>
          )}
          {confirming && outcome.warning && (
            <Text size={200} style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>
              {pickText(outcome.warning, lang)}
            </Text>
          )}
          <div className={styles.reviewMetrics}>
            {actionKinds.map((kind) => {
              const totals = outcome.actions[kind];
              return totals.count > 0 && (
                <Text key={kind} size={200}>
                  {labels[kind]} {totals.count} · {formatBytes(totals.bytes)}
                </Text>
              );
            })}
            {outcome.skipped_locked_files > 0 && (
              <Text size={200}>{zh ? '跳过（占用）' : 'Skipped (locked)'} {outcome.skipped_locked_files}</Text>
            )}
            {outcome.skipped_protected_files > 0 && (
              <Text size={200}>{zh ? '跳过（受保护）' : 'Skipped (protected)'} {outcome.skipped_protected_files}</Text>
            )}
            {!!outcome.review?.directories && (
              <Text size={200}>
                {report.dry_run
                  ? (zh ? '待检查是否为空的目录' : 'Directories to check for emptiness')
                  : (zh ? '已移除空目录' : 'Empty directories removed')} {outcome.review.directories}
              </Text>
            )}
            {!!outcome.review?.skipped_changed && (
              <Text size={200}>{zh ? '跳过（已变更）' : 'Skipped (changed)'} {outcome.review.skipped_changed}</Text>
            )}
            {!!outcome.review?.skipped_missing && (
              <Text size={200}>{zh ? '跳过（已不在原路径）' : 'Skipped (missing)'} {outcome.review.skipped_missing}</Text>
            )}
            {outcome.failed_files > 0 && (
              <Text size={200} weight="semibold">
                {zh ? '失败' : 'Failed'} {outcome.failed_files}
              </Text>
            )}
            {outcome.deleted_files === 0 && outcome.skipped_locked_files === 0
              && outcome.skipped_protected_files === 0 && outcome.failed_files === 0
              && !outcome.review?.directories && !outcome.review?.skipped_changed && !outcome.review?.skipped_missing && (
              <Text size={200}>{zh ? '无待处理目标' : 'No targets assigned to this rule'}</Text>
            )}
          </div>
          {outcome.errors.length > 0 && (
            <ul className={styles.reviewErrors}>
              {outcome.errors.map((error, index) => <li key={index}><Text size={200}>{error}</Text></li>)}
              {outcome.failed_files > outcome.errors.length && (
                <li><Text size={200}>
                  {zh
                    ? `还有 ${outcome.failed_files - outcome.errors.length} 项失败未展开`
                    : `${outcome.failed_files - outcome.errors.length} more failures`}
                </Text></li>
              )}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
};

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
  const [activeId, setActiveId] = useState<string | null>(
    entries.length > 0 ? entries[0].rule.id : null
  );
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  React.useLayoutEffect(() => {
    setConfirmation(null);
    return reviewGuard.invalidate;
  }, [reviewGuard, visible, requestedRule, entries, summary, selectedIds, scanning, activeMaintenance]);

  useEffect(() => {
    selectionRevision.current += 1;
    setPreviewItem(null);
    setPreviewLoading(false);
    setActiveId((id) => entries.some((entry) => entry.rule.id === id)
      ? id : entries[0]?.rule.id ?? null);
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

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return entries.filter((e) => {
      if (groupFilter !== 'ALL' && e.rule.group.zh !== groupFilter) return false;
      if (!q) return true;
      return (
        e.rule.name.zh.toLowerCase().includes(q) ||
        e.rule.name.en.toLowerCase().includes(q) ||
        e.rule.description.zh.toLowerCase().includes(q) ||
        e.rule.description.en.toLowerCase().includes(q)
      );
    });
  }, [entries, groupFilter, deferredSearch]);

  const activeEntry = useMemo(() => {
    if (previewItem && previewItem.id === activeId) return previewItem;
    return entries.find((e) => e.rule.id === activeId)?.rule || null;
  }, [entries, activeId, previewItem]);

  const selectedEntries = useMemo(
    () => entries.filter((e) => selectedIds.has(e.rule.id) && canSelectRule(e, scope, summary)),
    [entries, selectedIds, scope, summary]
  );

  const selectedBytes = useMemo(
    () => calculateSelectedBytes(selectedEntries, summary),
    [selectedEntries, summary]
  );
  const pendingScan = lang === 'zh' ? '待扫描' : 'Pending scan';
  const totalScanLabel = summary ? formatBytes(summary.cleanable_bytes) : pendingScan;
  const recommendedLabel = recommendedBytes === null ? pendingScan : formatBytes(recommendedBytes);
  const selectedLabel = selectedBytes === null ? pendingScan : formatBytes(selectedBytes);
  const deltaLabel = change
    ? `${change.delta > 0 ? '+' : change.delta < 0 ? '−' : ''}${formatBytes(Math.abs(change.delta))}`
    : (lang === 'zh' ? '无法测量' : 'Unavailable');

  const failedCount = lastReport?.outcomes.reduce((count, row) => count + row.failed_files, 0) ?? 0;
  const zh = lang === 'zh';
  const labels = {
    all: {
      scan: zh ? '一键扫描垃圾' : 'Scan Space',
      search: zh ? '搜索清理规则…' : 'Search cleanup rules…',
      candidates: zh ? '全部候选' : 'All candidates',
      review: zh ? '核对本次清理' : 'Review Cleanup',
    },
    developer: {
      scan: zh ? '扫描开发缓存' : 'Scan developer caches',
      search: zh ? '搜索开发工具…' : 'Search tools…',
      candidates: zh ? '开发缓存候选' : 'Developer cache candidates',
      review: zh ? '核对开发缓存清理' : 'Review developer cache cleanup',
    },
    apps: {
      scan: zh ? '扫描应用缓存与安装包' : 'Scan app caches and installers',
      search: zh ? '搜索应用…' : 'Search apps…',
      candidates: zh ? '应用清理候选' : 'App cleanup candidates',
      review: zh ? '核对应用深度清理' : 'Review deep app cleanup',
    },
  }[scope];
  const pending = manual && !summary;
  const busy = scanning || cleanupPhase !== null;
  const hits = manual && summary
    ? entries.filter((entry) => canSelectRule(entry, scope, summary)).length
    : 0;

  const toggleSelect = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const applyPreset = (mode: 'recommended' | 'standard' | 'none') => {
    const next = new Set<string>();
    if (!manual && mode !== 'none') {
      entries.forEach((e) => {
        if (e.rule.is_system_task) return;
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
    if (deferredSearch || groupFilter !== 'ALL') return;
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
    manual, onScopeChange]);

  const runCleanup = async (action: 'preview' | 'simulate' | 'execute') => {
    const ids = selectedEntries.map(({ rule }) => rule.id);
    const planId = confirmation?.plan_id;
    if (!visible || scanning || cleanupPhase || ids.length === 0) return;
    if (action === 'execute' && (!planId || !reviewGuard.consume(planId))) return;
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
          setConfirmation(review);
        }
      } else if (action === 'execute' && planId) {
        const { report, system, before_disk: before } = await api.confirmCleanup(planId);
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

  const levelBadge = (lv: number) => {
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
        <TabList size="small" selectedValue={scope} style={{ flexWrap: 'wrap' }}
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
        {manual && (
          <Text size={200} weight="semibold">
            {pending
              ? (zh ? '先扫描当前范围，再手动勾选。' : 'Scan this tab first, then select rules manually.')
              : (zh ? `${hits} / ${entries.length} 条规则命中可清理文件`
                : `${hits} of ${entries.length} rules matched eligible files`)}
          </Text>
        )}
      </div>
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
        <MessageBar intent={failedCount > 0 || (!lastReport.dry_run && lastReport.total_skipped_files > 0) ? 'warning' : lastReport.dry_run ? 'info' : 'success'}>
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
          </MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <Button
            appearance="primary"
            icon={scanning ? <Spinner size="tiny" /> : <Broom24Regular />}
            disabled={scanning || cleanupPhase !== null}
            onClick={() => onScan()}
          >
            {scanning ? (zh ? '正在扫描…' : 'Scanning…') : labels.scan}
          </Button>
          {!manual && <>
            <Button disabled={busy} size="small" onClick={() => applyPreset('recommended')}>
              {lang === 'zh' ? '推荐项 (L3)' : 'Recommended (L3)'}
            </Button>
            <Button disabled={busy} size="small" onClick={() => applyPreset('standard')}>
              {lang === 'zh' ? '标准清理 (L2+L3)' : 'Standard (L2+L3)'}
            </Button>
          </>}
          <Button disabled={busy || selectedEntries.length === 0} size="small" appearance="subtle" onClick={() => applyPreset('none')}>
            {lang === 'zh' ? '取消全选' : 'Clear'}
          </Button>
          {!manual && <Button
            size="small"
            appearance="outline"
            icon={<Add20Regular />}
            disabled={busy}
            onClick={() => {
              setCustomPreview(null);
              setCustomError(null);
              setCustomModalOpen(true);
            }}
          >
            {lang === 'zh' ? '+ 自定义规则' : '+ Custom Rule'}
          </Button>}
        </div>
        <div className={styles.toolbarRight}>
          <Input
            contentBefore={<Search20Regular />}
            placeholder={labels.search}
            value={search}
            onChange={(_, d) => setSearch(d.value)}
            style={{ width: 220 }}
          />
        </div>
      </div>

      {scope === 'apps' && (
        <div className={styles.scope}>
          <Text size={200} style={{ flex: '1 1 320px', color: tokens.colorNeutralForeground2 }}>
            {zh
              ? '仅清理至少 7 天未修改的应用缓存，以及至少 30 天未修改且版本低于已安装版本的 PowerToys 安装包。'
              : 'Eligible app caches must be unchanged for 7 days. PowerToys installers must be unchanged for 30 days and older than the installed version.'}
          </Text>
          {visible && <PackageInventoryButton lang={lang} inventory={inventory} scanned={!!summary} />}
        </div>
      )}
      {scope === 'developer' && (
        <div className={styles.scopeInfo}>
          <Text size={200}>
            {zh
              ? '仅处理至少 7 天未修改的已识别缓存。清理后可能需要重新下载依赖或编译，离线构建可能失败。'
              : 'Only recognized caches unchanged for at least 7 days are eligible. Cleanup may require downloads or recompilation and can break offline builds.'}
          </Text>
          <details>
            <summary style={{ cursor: 'pointer', color: tokens.colorBrandForeground1 }}>
              {zh ? '保留哪些内容？如何清理 uv 和 pnpm 共享仓库？' : 'What stays? How do I prune uv and the pnpm store?'}
            </summary>
            <Text block size={200}>
              {zh
                ? '保留 node_modules、_npx、虚拟环境、工具链、uv 缓存和 pnpm 共享仓库。可按需在终端手动运行 '
                : 'Keeps node_modules, _npx, virtual environments, toolchains, uv caches and the pnpm store. In a terminal you can run '}
              <code>uv cache prune</code>{zh ? ' 或 ' : ' or '}<code>pnpm store prune</code>
              {zh ? '。uv 清理可能移除集中存放的项目环境，后续需要重建。DismNext 不会自动执行这些命令。'
                : '. uv may remove centrally stored project environments that will need to be rebuilt. DismNext does not run these commands.'}
            </Text>
          </details>
        </div>
      )}
      {scope === 'all' && <div className={styles.pills}>
        <Button
          size="small"
          appearance={groupFilter === 'ALL' ? 'primary' : 'outline'}
          onClick={() => setGroupFilter('ALL')}
        >
          {lang === 'zh' ? `全部 (${entries.length})` : `All (${entries.length})`}
        </Button>
        {groups.map(([zhKey, label]) => (
          <Button
            key={zhKey}
            size="small"
            appearance={groupFilter === zhKey ? 'primary' : 'outline'}
            onClick={() => setGroupFilter(zhKey)}
          >
            {label}
          </Button>
        ))}
      </div>}

      <div className={styles.split}>
        <div className={styles.listCard}>
          <div className={styles.listScroll}>
            {filtered.length === 0 && <Text className={styles.empty}>
              {manual && entries.length === 0
                ? (zh ? '当前范围没有适用的规则，可重新扫描。' : 'No rules apply in this tab. Try scanning again.')
                : (zh ? '没有与当前筛选条件匹配的规则。' : 'No rules match the current filters.')}
            </Text>}
            {filtered.map((entry) => {
              const r = entry.rule;
              const selectable = canSelectRule(entry, scope, summary);
              const isSelected = selectable && selectedIds.has(r.id);
              const isActive = activeId === r.id;
              return (
                <div
                  key={r.id}
                  ref={r.id === requestedRule ? requestedRow : undefined}
                  className={`${styles.row} ${isActive ? styles.rowActive : ''}`}
                  onClick={() => handleSelectRow(entry)}
                >
                  <div className={styles.rowMain}>
                    <Checkbox
                      aria-label={pickText(r.name, lang)}
                      checked={isSelected}
                      disabled={busy || !selectable}
                      onClick={(ev) => ev.stopPropagation()}
                      onChange={() => toggleSelect(r.id)}
                    />
                    <div className={styles.rowTitleWrap}>
                      <div className={styles.rowTitleLine}>
                        <Text weight="semibold" truncate={!manual}>
                          {pickText(r.name, lang)}
                        </Text>
                        {r.source === 'win11-modern' && (
                          <Badge size="small" appearance="outline" color="brand">
                            Win11
                          </Badge>
                        )}
                        {r.source === 'custom' && (
                          <Badge size="small" appearance="outline" color="informative">
                            {lang === 'zh' ? '自定义' : 'Custom'}
                          </Badge>
                        )}
                        {levelBadge(r.level)}
                        {r.is_system_task && (
                          <Badge size="small" appearance="tint" color="subtle">
                            {lang === 'zh' ? '系统任务' : 'System Task'}
                          </Badge>
                        )}
                      </div>
                      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} truncate title={pickText(r.description, lang)}>
                        {manual
                          ? (!entry.scanned || pending ? pendingScan
                            : (zh ? `${r.cleanable_count} 个可清理文件` : `${r.cleanable_count} eligible ${r.cleanable_count === 1 ? 'file' : 'files'}`))
                          : `${pickText(r.group, lang)} · ${pickText(r.description, lang)}`}
                      </Text>
                    </div>
                  </div>
                  <div className={styles.rowMetrics}>
                    {!pending && (r.skipped_locked_count > 0 || r.skipped_protected_count > 0) && (
                      <Tooltip
                        content={
                          lang === 'zh'
                            ? `已自动跳过：${r.skipped_locked_count} 个被占用，${r.skipped_protected_count} 个受保护`
                            : `Auto-skipped: ${r.skipped_locked_count} locked, ${r.skipped_protected_count} protected`
                        }
                        relationship="label"
                      >
                        <Badge size="small" appearance="tint" color="warning">
                          {r.skipped_locked_count + r.skipped_protected_count}
                        </Badge>
                      </Tooltip>
                    )}
                    <Text
                      weight="semibold"
                      style={{
                        minWidth: 74,
                        textAlign: 'right',
                        color:
                          r.cleanable_bytes > 0
                            ? tokens.colorBrandForeground1
                            : tokens.colorNeutralForeground3,
                      }}
                    >
                      {entry.scanned && !pending ? formatBytes(r.cleanable_bytes) : '—'}
                    </Text>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className={styles.drawer}>
          {activeEntry ? (
            <>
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
                          setActiveId(res.items.length > 0 ? res.items[0].rule.id : null);
                          setPreviewItem(null);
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
                  {levelBadge(activeEntry.level)}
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

              {!manual && activeEntry.system_task_proc && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    padding: '10px',
                    borderRadius: tokens.borderRadiusMedium,
                    backgroundColor: tokens.colorNeutralBackground1,
                    border: `1px solid ${tokens.colorBrandStroke2}`,
                  }}
                >
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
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

              {pending && !previewItem && !previewLoading ? (
                <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                  {zh ? '点击规则可单独预览。扫描当前范围后可手动勾选。' : 'Click a rule to preview it. Scan this tab to enable selection.'}
                </Text>
              ) : <>
              <div
                style={{
                  display: 'flex',
                  gap: '8px',
                  flexWrap: 'wrap',
                  padding: '8px',
                  borderRadius: tokens.borderRadiusMedium,
                  backgroundColor: tokens.colorNeutralBackground1,
                }}
              >
                <Badge appearance="tint" color="success">
                  {lang === 'zh' ? '可清理' : 'Ready'}: {formatBytes(activeEntry.cleanable_bytes)} (
                  {activeEntry.cleanable_count})
                </Badge>
                <Badge appearance="tint" color="warning">
                  {lang === 'zh' ? '占用跳过' : 'Locked'}:{' '}
                  {formatBytes(activeEntry.skipped_locked_bytes)} ({activeEntry.skipped_locked_count})
                </Badge>
                <Badge appearance="tint" color="danger">
                  {lang === 'zh' ? '受保护' : 'Protected'}:{' '}
                  {formatBytes(activeEntry.skipped_protected_bytes)} (
                  {activeEntry.skipped_protected_count})
                </Badge>
              </div>

              <Text size={200} weight="semibold">
                {lang === 'zh'
                  ? `Dry-Run 文件预览（最多展示前 100 个大文件）`
                  : `Dry-Run File Preview (Top 100 largest files)`}
              </Text>

              <div className={styles.fileList}>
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
                            {f.status}
                          </Text>
                        </div>
                        <Text size={200} weight="semibold">
                          {formatBytes(f.size_bytes)}
                        </Text>
                      </div>
                      <Text
                        size={100}
                        style={{
                          wordBreak: 'break-all',
                          color: tokens.colorNeutralForeground2,
                          fontFamily: 'Consolas, monospace',
                        }}
                      >
                        {f.path}
                      </Text>
                      {f.reason && (
                        <Text size={100} style={{ color: tokens.colorPaletteDarkOrangeForeground2 }}>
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
              </>}
            </>
          ) : (
            <Text>{lang === 'zh' ? '点击左侧规则查看文件级预览' : 'Select a rule to preview'}</Text>
          )}
        </div>
      </div>

      <div className={styles.footer}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div className={styles.reviewMetrics}>
            <Text>{labels.candidates} · {totalScanLabel}</Text>
            {!manual && <Text>{zh ? '推荐项 (L3)' : 'Recommended (L3)'} · {recommendedLabel}</Text>}
            <Text weight="bold" style={{ color: tokens.colorBrandForeground1 }}>
              {lang === 'zh'
                ? `已勾选 ${selectedEntries.length} 项 · ${selectedLabel}`
                : `${selectedEntries.length} selected · ${selectedLabel}`}
            </Text>
          </div>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            {manual
              ? (zh ? '仅处理本页手动勾选的项目，同一目标只计一次。'
                : 'Only items selected in this tab are included. Shared targets are counted once.')
              : lang === 'zh'
              ? '每组按各盘合计，同一目标只计一次。推荐项不含系统任务。'
              : 'Each total counts targets once across drives. Recommendations exclude system tasks.'}
          </Text>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <Button
            disabled={scanning || cleanupPhase !== null || selectedEntries.length === 0}
            onClick={() => void runCleanup('simulate')}
          >
            {cleanupPhase === 'simulate'
              ? (lang === 'zh' ? '正在模拟…' : 'Simulating…')
              : (lang === 'zh' ? '模拟清理 (Dry Run)' : 'Simulate (Dry Run)')}
          </Button>
          <Button
            appearance="primary"
            icon={<Delete24Regular />}
            disabled={scanning || cleanupPhase !== null || selectedEntries.length === 0}
            onClick={() => void runCleanup('preview')}
          >
            {cleanupPhase === 'preview'
              ? (lang === 'zh' ? '正在准备预览…' : 'Preparing review…')
              : (lang === 'zh' ? '核对并清理选中项' : 'Review and Clean Selected')}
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
              <Text>
                {lang === 'zh'
                  ? '仅处理本次核对时记录的目标。执行前会复核目标，已变更、移走或被占用的项目会跳过。计划有效期为 5 分钟。'
                  : 'Only targets recorded for this review are eligible. Changed, missing, or locked targets are skipped. This plan expires after 5 minutes.'}
              </Text>
              {confirmation && (
                <>
                  <div style={{ marginTop: 8 }}>
                    <Text weight="semibold">
                      {lang === 'zh' ? '各盘预计处理' : 'Planned across drives'} · {formatBytes(confirmation.report.total_deleted_bytes)}
                    </Text>
                  </div>
                  <CleanupDetails lang={lang} report={confirmation.report} confirming />
                </>
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" disabled={cleanupPhase !== null} onClick={dismissConfirmation}>
                {lang === 'zh' ? '取消' : 'Cancel'}
              </Button>
              <Button
                appearance="primary"
                disabled={scanning || cleanupPhase !== null}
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
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <Text weight="semibold">
                      {lastReport.dry_run
                        ? (lang === 'zh' ? '各盘预计处理' : 'Planned across drives')
                        : (lang === 'zh' ? '各盘已处理' : 'Processed across drives')}
                      {' · '}{formatBytes(lastReport.total_deleted_bytes)}
                    </Text>
                    {!lastReport.dry_run && (
                      <Text>
                        {lang === 'zh' ? '系统盘可用空间变化' : 'System drive free space change'} · {deltaLabel}
                        {change && ` (${change.root} ${formatBytes(change.before)} → ${formatBytes(change.after)})`}
                      </Text>
                    )}
                    <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                      {lang === 'zh'
                        ? '移入回收站的文件仍占用空间。其他磁盘读写也会影响执行前后测得的可用空间。'
                        : 'Files in the Recycle Bin still take up space. Other disk activity can affect the free space measured before and after cleanup.'}
                    </Text>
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
                    {lang === 'zh' ? '安全等级：' : 'Level:'}
                  </Text>
                  {[3, 2, 1].map((lv) => (
                    <Button
                      key={lv}
                      size="small"
                      appearance={customLevel === lv ? 'primary' : 'outline'}
                      onClick={() => setCustomLevel(lv)}
                    >
                      {lv === 3 ? 'L3 推荐' : lv === 2 ? 'L2 标准' : 'L1 谨慎'}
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
