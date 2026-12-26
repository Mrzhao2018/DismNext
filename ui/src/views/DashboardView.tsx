import { useMaintenance } from '../MaintenanceJobs';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Spinner,
  Text,
  tokens,
} from '@fluentui/react-components';
import {
  AppsRegular, ArrowClockwise20Regular, ArrowDownload20Regular, ArrowRightRegular,
  ArrowUpRightRegular, BoxRegular, BroomRegular, ChevronRightRegular, DeveloperBoardRegular,
  DocumentTextRegular, HistoryRegular, InfoRegular, PuzzlePieceRegular, RocketRegular, SearchRegular,
  SettingsRegular, ToolboxRegular,
} from '@fluentui/react-icons';
import { DriveIllustration } from './DriveIllustration';
import './overview.css';
import {
  AppxPackageInfo,
  CleanupRuleEntry,
  DriverListPayload,
  HealthReportPayload,
  Lang,
  StartupItem,
  SysInfoPayload,
  SystemInfo,
  SystemTaskStatus,
  WindowsFeatureInfo,
  api,
  formatBytes,
} from '../api';

export type DashboardTargetTab =
  | 'dashboard'
  | 'cleanup'
  | 'diskmap'
  | 'drivers'
  | 'features'
  | 'optimize'
  | 'startup'
  | 'appx'
  | 'rescue'
  | 'snapshots';

interface Props {
  lang: Lang;
  sysPayload: SysInfoPayload | null;
  cleanupEntries: CleanupRuleEntry[] | null;
  candidateBytes: number | null;
  recommendedBytes: number | null;
  snapshotCount: number | null;
  scanning: boolean;
  onScanCleanup: () => Promise<void>;
  onRefreshSystem: () => Promise<void>;
  onNavigate: (tab: DashboardTargetTab) => void;
  onSystemUpdated: (sys: SystemInfo) => void;
}

const KEY_FEATURES = [
  { id: 'Microsoft-Windows-Subsystem-Linux', label: 'WSL' },
  { id: 'VirtualMachinePlatform', label: 'VM Platform' },
  { id: 'HypervisorPlatform', label: 'Hypervisor' },
  { id: 'NetFx3', label: '.NET 3.5' },
  { id: 'Recall', label: 'Recall' },
  { id: 'SMB1Protocol', label: 'SMB 1.0' },
];

export const DashboardView: React.FC<Props> = ({
  lang,
  sysPayload,
  cleanupEntries,
  candidateBytes,
  recommendedBytes,
  snapshotCount,
  scanning,
  onScanCleanup,
  onRefreshSystem,
  onNavigate,
  onSystemUpdated,
}) => {
  const { active: activeMaintenance, run: runMaintenance } = useMaintenance();
  const [showDetails, setShowDetails] = useState(false);
  const [loadingStats, setLoadingStats] = useState(true);
  const [driverPayload, setDriverPayload] = useState<DriverListPayload | null>(null);
  const [features, setFeatures] = useState<WindowsFeatureInfo[] | null>(null);
  const [startupItems, setStartupItems] = useState<StartupItem[] | null>(null);
  const [appxPackages, setAppxPackages] = useState<AppxPackageInfo[] | null>(null);
  const [sysTaskStatus, setSysTaskStatus] = useState<SystemTaskStatus | null>(null);
  const [taskRunning, setTaskRunning] = useState(false);
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false);
  const [taskFeedback, setTaskFeedback] = useState<string | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportData, setReportData] = useState<HealthReportPayload | null>(null);

  const handleExportReport = async () => {
    setReportLoading(true);
    setReportError(null);
    try {
      const data = await api.exportHealthReport(lang);
      setReportData(data);
    } catch (error) {
      setReportError(String(error));
    } finally {
      setReportLoading(false);
    }
  };

  const downloadTextFile = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const loadMetrics = useCallback(async (refresh = false) => {
    setLoadingStats(true);
    try {
      const [drvRes, featRes, stRes, appxRes, taskRes] = await Promise.allSettled([
        api.getDrivers(),
        api.getFeatures(),
        api.getStartupItems(),
        api.getAppxPackages(),
        api.getSysTaskStatus(),
        refresh ? onRefreshSystem() : undefined,
      ]);
      setDriverPayload(drvRes.status === 'fulfilled' ? drvRes.value : null);
      setFeatures(featRes.status === 'fulfilled' ? featRes.value.features : null);
      setStartupItems(stRes.status === 'fulfilled' ? stRes.value.items : null);
      setAppxPackages(appxRes.status === 'fulfilled' ? appxRes.value.packages : null);
      setSysTaskStatus(taskRes.status === 'fulfilled' ? taskRes.value : null);
    } finally {
      setLoadingStats(false);
    }
  }, [onRefreshSystem]);

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics]);

  const handleRunComponentCleanup = async () => {
    setConfirmCleanupOpen(false);
    setTaskRunning(true);
    setTaskFeedback(null);
    try {
      const result = await runMaintenance({ kind: 'system_task', task_id: 'component_cleanup' },
        lang === 'zh' ? '组件存储清理' : 'Component Store Cleanup');
      if (!result) return;
      const { outcome, system } = result;
      setSysTaskStatus(outcome.status);
      onSystemUpdated(system);
      setTaskFeedback(outcome.output);
    } catch (e) {
      setTaskFeedback(String(e));
    } finally {
      setTaskRunning(false);
    }
  };

  const zh = lang === 'zh';
  const disk = sysPayload?.system.system_disk;
  const percent = disk && disk.total_bytes > 0
    ? Math.max(0, Math.min(100, 100 * disk.used_bytes / disk.total_bytes)) : null;
  const drive = disk?.root.replace(/[\\/]+$/, '') ?? '—';
  const startups = startupItems?.filter((item) => item.enabled).length;
  const optional = appxPackages?.filter((item) => item.category === 'bloatware').length;
  const enabled = features?.filter((item) => item.enabled).length;
  const rules = cleanupEntries?.length;
  const stats = [
    {
      tab: 'startup', icon: <RocketRegular />, tone: 'orange',
      title: zh ? '开机启动项' : 'Startup',
      amount: startups, unit: zh ? '项启用' : 'enabled',
      detail: startupItems && (zh ? '共 ' + startupItems.length + ' 个启动项' : startupItems.length + ' startup entries'),
    },
    {
      tab: 'appx', icon: <AppsRegular />, tone: 'violet',
      title: zh ? '商店应用' : 'Store apps',
      amount: appxPackages?.length, unit: zh ? '个应用' : 'apps',
      detail: appxPackages && (zh ? '其中 ' + optional + ' 个可选预装' : optional + ' optional preinstalled apps'),
    },
    {
      tab: 'drivers', icon: <DeveloperBoardRegular />, tone: 'blue',
      title: zh ? '第三方驱动' : 'Drivers',
      amount: driverPayload?.drivers.length, unit: zh ? '个驱动' : 'drivers',
      detail: driverPayload && (zh ? driverPayload.outdated_count + ' 个旧版 · ' : driverPayload.outdated_count + ' older · ') + formatBytes(driverPayload.outdated_bytes),
    },
    {
      tab: 'features', icon: <PuzzlePieceRegular />, tone: 'teal',
      title: zh ? '可选功能' : 'Features',
      amount: enabled, unit: zh ? '项启用' : 'enabled',
      detail: features && (zh ? '共 ' + features.length + ' 项 Windows 功能' : features.length + ' Windows features'),
    },
  ] as const;
  const tools = [
    { key: 'optimize', title: zh ? '系统优化' : 'Optimization', icon: <SettingsRegular />,
      detail: zh ? (sysPayload?.catalog.optimization_items_total ?? '—') + ' 项优化设置' : (sysPayload?.catalog.optimization_items_total ?? '—') + ' settings',
      open: () => onNavigate('optimize') },
    { key: 'rescue', title: zh ? '系统急救箱' : 'Rescue center', icon: <ToolboxRegular />,
      detail: zh ? '检查与修复系统' : 'Check and repair', open: () => onNavigate('rescue') },
    { key: 'snapshots', title: zh ? '快照回滚' : 'Snapshots', icon: <HistoryRegular />,
      detail: zh ? (snapshotCount ?? '—') + ' 份快照' : (snapshotCount ?? '—') + ' saved', open: () => onNavigate('snapshots') },
    { key: 'winsxs', title: zh ? '组件清理' : 'Component cleanup', icon: <BoxRegular />,
      detail: zh ? '清理旧版 WinSxS' : 'WinSxS cleanup', open: () => setConfirmCleanupOpen(true) },
  ];
  const startScan = () => {
    onNavigate('cleanup');
    void onScanCleanup();
  };
  const scanned = candidateBytes !== null;

  return (
    <div className="overview">
      {reportError && <Text role="alert" style={{ color: tokens.colorPaletteRedForeground1 }}>{reportError}</Text>}
      <div className="overview-top">
        <section className="overview-hero">
          <DriveIllustration />
          <div className="overview-copy">
            <div className="overview-kicker"><BroomRegular/>{zh ? '空间回收' : 'Storage cleanup'}</div>
            <h2>{scanned
              ? zh ? '发现 ' + formatBytes(candidateBytes) + ' 候选文件' : formatBytes(candidateBytes) + ' found'
              : zh ? '查找可清理的文件' : 'Find files to clean'}</h2>
            <p>{scanned
              ? (zh ? '各盘已去重，推荐清理 ' : 'Across drives. Recommended: ') + (recommendedBytes === null ? '—' : formatBytes(recommendedBytes))
              : zh ? '检查' + (rules == null ? '' : ' ' + rules + ' 条') + '清理规则，确认后才会删除文件。'
              : 'Review ' + (rules ?? '') + ' rules before removing any files.'}</p>
            <div className="overview-actions">
              <Button size="large" appearance="primary" icon={scanning ? <Spinner size="tiny" /> : scanned ? <ArrowRightRegular /> : <SearchRegular />}
                disabled={scanning} onClick={scanned ? () => onNavigate('cleanup') : startScan}>
                {scanning ? zh ? '正在扫描…' : 'Scanning…' : scanned ? zh ? '查看结果' : 'View results' : zh ? '开始扫描' : 'Start scan'}
              </Button>
              <Button appearance="transparent" disabled={scanning} onClick={scanned ? startScan : () => onNavigate('cleanup')}
                icon={<ChevronRightRegular />} iconPosition="after">
                {scanned ? zh ? '重新扫描' : 'Rescan' : zh ? '查看规则' : 'View rules'}
              </Button>
            </div>
          </div>
        </section>
        <section className="overview-storage overview-surface">
          <div className="overview-bar">
            <h2>{zh ? '系统盘' : 'System drive'} ({drive})</h2>
            <Button appearance="transparent" icon={<ArrowUpRightRegular />} iconPosition="after"
              onClick={() => onNavigate('diskmap')}>{zh ? '空间分析' : 'Analyze'}</Button>
          </div>
          <div className="overview-usage">
            <div className="overview-ring">
              <svg viewBox="0 0 128 128" aria-hidden>
                <defs><linearGradient id="ringFill" x1="1" y1=".25" x2="0" y2=".8">
                  <stop stopColor="#574de2" /><stop offset="1" stopColor="#9684fc" />
                </linearGradient></defs>
                <circle cx="64" cy="64" r="56" stroke="var(--colorNeutralBackground4)" />
                {!!percent && <circle transform="rotate(-90 64 64)" cx="64" cy="64" r="56" pathLength="100"
                  strokeDasharray={percent + ' 100'} strokeLinecap={percent > 96 ? 'butt' : 'round'} stroke="url(#ringFill)" />}
              </svg>
              <div><strong>{percent == null ? '—' : percent.toFixed(1) + '%'}</strong><span>{zh ? '已使用' : 'Used'}</span></div>
            </div>
            <dl>
              <div><dt><i />{zh ? '已用' : 'Used'}</dt><dd>{disk ? formatBytes(disk.used_bytes) : '—'}</dd></div>
              <div><dt><i />{zh ? '可用' : 'Free'}</dt><dd>{disk ? formatBytes(disk.free_bytes) : '—'}</dd></div>
              <div><dt>{zh ? '总容量' : 'Total'}</dt><dd>{disk ? formatBytes(disk.total_bytes) : '—'}</dd></div>
            </dl>
          </div>
        </section>
      </div>

      <section>
        <div className="overview-bar overview-heading">
          <h2>{zh ? '管理概览' : 'At a glance'}</h2>
          <div className="overview-buttons">
            <Button appearance="subtle" icon={<InfoRegular />} onClick={() => setShowDetails(true)}>
              {zh ? '更多信息' : 'Details'}
            </Button>
            <Button appearance="subtle" icon={loadingStats ? <Spinner size="tiny" /> : <ArrowClockwise20Regular />}
              disabled={loadingStats} onClick={() => void loadMetrics(true)}>{zh ? '刷新' : 'Refresh'}</Button>
          </div>
        </div>
        <div className="overview-cards">
          {stats.map((stat) => (
            <button key={stat.tab} type="button" className="overview-surface overview-stat"
              onClick={() => onNavigate(stat.tab)}>
              <span className="overview-stat-head"><span className={'overview-icon ' + stat.tone}>{stat.icon}</span>{stat.title}<ChevronRightRegular /></span>
              <span className="overview-count"><strong>{stat.amount ?? '—'}</strong>{stat.unit}</span>
              <span className="overview-detail">{stat.detail ?? (loadingStats ? zh ? '正在读取…' : 'Loading…' : zh ? '未能读取，点击查看' : 'Unavailable · Open')}</span>
            </button>
          ))}
        </div>
      </section>
      <section>
        <div className="overview-bar overview-heading">
          <h2>{zh ? '维护工具' : 'Maintenance'}</h2>
          <Button appearance="subtle" disabled={reportLoading} icon={reportLoading ? <Spinner size="tiny" /> : <DocumentTextRegular />}
            onClick={handleExportReport}>{reportLoading ? zh ? '正在生成…' : 'Generating…' : zh ? '导出体检报告' : 'Health report'}</Button>
        </div>
        <div className="overview-tools overview-surface">
          {tools.map((tool) => <button type="button" key={tool.key} onClick={tool.open}
            disabled={tool.key === 'winsxs' && (taskRunning || !!activeMaintenance)}>
            {tool.key === 'winsxs' && taskRunning ? <Spinner size="tiny" /> : tool.icon}
            <span><strong>{tool.title}</strong><small>{tool.detail}</small></span>
          </button>)}
        </div>
        {taskFeedback && <pre className="overview-feedback" role="status">{taskFeedback}</pre>}
      </section>

      <Dialog open={showDetails} onOpenChange={(_, d) => setShowDetails(d.open)}>
        <DialogSurface className="dn-dialog">
          <DialogBody>
            <DialogTitle>{zh ? '存储与 Windows 功能' : 'Storage and Windows features'}</DialogTitle>
            <DialogContent>
              <div className="dn-options" aria-busy={loadingStats}>
                <div className="dn-setting">
                  <span>{zh ? '第三方驱动总占用' : 'All third-party drivers'}</span>
                  <strong>{driverPayload ? formatBytes(driverPayload.total_bytes) : '—'}</strong>
                </div>
                <div className="dn-setting">
                  <span>{zh ? '可能未被引用的安装缓存' : 'Potentially unused installer files'}</span>
                  <strong>{sysTaskStatus ? sysTaskStatus.orphaned_installer_count + (zh ? ' 个 · ' : ' files · ') + formatBytes(sysTaskStatus.orphaned_installer_bytes) : '—'}</strong>
                </div>
                <Text size={200} style={{ color: tokens.colorNeutralForeground2 }}>{zh
                  ? '安装缓存可能用于修复或卸载软件，建议保留。'
                  : 'Keep installer files for future repairs and uninstalls.'}</Text>
                <div className="dn-setting"><span>CompactOS</span>
                  <strong>{!sysTaskStatus ? '—' : sysTaskStatus.compact_os_enabled ? (zh ? '已开启' : 'On') : (zh ? '未开启' : 'Off')}</strong>
                </div>
                {KEY_FEATURES.map(({ id, label }) => {
                  const feature = features?.find((item) => item.name === id);
                  return feature && <div key={id} className="dn-setting">
                    <span>{label}</span>
                    <Badge color={feature.enabled ? 'success' : 'subtle'} appearance="tint">
                      {feature.enabled ? (zh ? '已启用' : 'Enabled') : (zh ? '未启用' : 'Disabled')}
                    </Badge>
                  </div>;
                })}
              </div>
            </DialogContent>
            <DialogActions><Button onClick={() => setShowDetails(false)}>{zh ? '关闭' : 'Close'}</Button></DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog open={confirmCleanupOpen} onOpenChange={(_, d) => setConfirmCleanupOpen(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>
              {lang === 'zh' ? '确认执行 WinSxS 组件深度清理？' : 'Confirm DISM Component Cleanup'}
            </DialogTitle>
            <DialogContent>
              <Text>
                {lang === 'zh'
                  ? '将调用 Dism.exe (/StartComponentCleanup) 清除已被取代的旧版本系统更新备份（耗时数十秒至数分钟）。执行后旧更新无法通过常规方式卸载，确定继续吗？'
                  : 'This invokes DISM /StartComponentCleanup to remove superseded WinSxS update backups. Older updates cannot be uninstalled afterward. Continue?'}
              </Text>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setConfirmCleanupOpen(false)}>
                {lang === 'zh' ? '取消' : 'Cancel'}
              </Button>
              <Button appearance="primary" onClick={() => void handleRunComponentCleanup()}>
                {lang === 'zh' ? '确认执行清理' : 'Confirm Cleanup'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog open={Boolean(reportData)} onOpenChange={(_, d) => !d.open && setReportData(null)}>
        <DialogSurface style={{ maxWidth: 760 }}>
          <DialogBody>
            <DialogTitle>
              {lang === 'zh' ? '系统健康体检报告预览' : 'System Health Report Preview'}
            </DialogTitle>
            <DialogContent>
              {reportData && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                    <Text size={300} style={{ color: tokens.colorNeutralForeground3 }}>
                      {reportData.os_summary} · {reportData.generated_at}
                    </Text>
                    <Badge
                      size="large"
                      appearance="filled"
                      color={
                        reportData.health_score >= 85
                          ? 'success'
                          : reportData.health_score >= 65
                          ? 'warning'
                          : 'danger'
                      }
                    >
                      {lang === 'zh' ? `健康评分 ${reportData.health_score} / 100` : `Health Score ${reportData.health_score} / 100`}
                    </Badge>
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: 12,
                      maxHeight: 360,
                      overflowY: 'auto',
                      borderRadius: tokens.borderRadiusMedium,
                      backgroundColor: tokens.colorNeutralBackground3,
                      fontFamily: 'Consolas, monospace',
                      fontSize: tokens.fontSizeBase200,
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {reportData.markdown}
                  </pre>
                </div>
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setReportData(null)}>
                {lang === 'zh' ? '关闭' : 'Close'}
              </Button>
              {reportData && (
                <>
                  <Button
                    appearance="outline"
                    icon={<ArrowDownload20Regular />}
                    onClick={() =>
                      downloadTextFile(
                        `dismnext-health-report-${reportData.generated_at.slice(0, 10)}.md`,
                        reportData.markdown,
                        'text/markdown;charset=utf-8'
                      )
                    }
                  >
                    {lang === 'zh' ? '下载 Markdown (.md)' : 'Download Markdown'}
                  </Button>
                  <Button
                    appearance="primary"
                    icon={<ArrowDownload20Regular />}
                    onClick={() =>
                      downloadTextFile(
                        `dismnext-health-report-${reportData.generated_at.slice(0, 10)}.html`,
                        reportData.html,
                        'text/html;charset=utf-8'
                      )
                    }
                  >
                    {lang === 'zh' ? '下载 HTML 报告' : 'Download HTML Report'}
                  </Button>
                </>
              )}
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
