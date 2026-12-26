import React, { useEffect, useId, useState } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle,
  Input, MessageBar, MessageBarBody, Spinner, Tab, TabList, Table, TableBody, TableCell, TableHeader,
  TableHeaderCell, TableRow, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular, CloudArrowDown20Regular, DesktopCheckmark20Regular, DesktopPulse20Regular,
  DesktopToolbox20Regular, DocumentSearch20Regular, GlobeSync20Regular, HardDrive20Regular,
  History20Regular, Image20Regular, LockClosed20Regular, Print20Regular, ShieldCheckmark20Regular,
  Toolbox20Regular,
} from '@fluentui/react-icons';
import { useMaintenance } from '../MaintenanceJobs';
import { Lang, MountedWim, RestorePointInfo, WimInspection, api } from '../api';

interface Props {
  lang: Lang;
  isAdmin: boolean;
}

interface RepairTool {
  id: string;
  icon: React.ReactNode;
  title: string;
  description: string;
  action: string;
  requiresAdmin: boolean;
  confirmation?: string;
}

function repairGroups(zh: boolean, isAdmin: boolean): { title: string; tools: RepairTool[] }[] {
  return [
    {
      title: zh ? '常见问题' : 'Common issues',
      tools: [
        {
          id: 'rebuild_icon_cache', icon: <Image20Regular />, requiresAdmin: false,
          title: zh ? '图标与缩略图缓存' : 'Icons and thumbnails',
          description: zh ? '桌面图标变白或文件预览显示错乱时，重建缓存。'
            : 'Rebuild the cache for blank icons or incorrect file previews.',
          action: zh ? '重建' : 'Rebuild',
          confirmation: zh ? '将删除当前用户未被占用的图标和缩略图缓存，并通知资源管理器刷新。首次打开文件夹时，预览可能稍慢。'
            : 'This removes unlocked icon and thumbnail caches for your account and refreshes Explorer. Previews may take longer to load at first.',
        },
        {
          id: 'flush_dns_network', icon: <GlobeSync20Regular />, requiresAdmin: false,
          title: isAdmin ? (zh ? 'DNS 与 Winsock' : 'DNS and Winsock') : (zh ? 'DNS 缓存' : 'DNS cache'),
          description: isAdmin
            ? (zh ? '清空 DNS 缓存并重置 Winsock，排查网络连接异常。'
              : 'Flush DNS and reset Winsock to troubleshoot connection issues.')
            : (zh ? '域名无法解析时刷新 DNS 缓存。标准用户模式会跳过 Winsock 重置。'
              : 'Flush the DNS cache for name resolution issues. Standard mode skips the Winsock reset.'),
          action: isAdmin ? (zh ? '重置' : 'Reset') : (zh ? '刷新' : 'Flush'),
          confirmation: isAdmin
            ? (zh ? '将执行 ipconfig /flushdns 和 netsh winsock reset。网络连接可能中断，建议完成后重启电脑。'
              : 'This runs ipconfig /flushdns and netsh winsock reset. You may lose connectivity. Restart your PC afterwards.')
            : (zh ? '将执行 ipconfig /flushdns 清空本机 DNS 缓存。当前权限下会保留 Winsock 设置。'
              : 'This runs ipconfig /flushdns to clear the local DNS cache. Your Winsock settings will stay unchanged.'),
        },
        {
          id: 'reset_windows_update', icon: <CloudArrowDown20Regular />, requiresAdmin: true,
          title: zh ? 'Windows 更新缓存' : 'Windows Update cache',
          description: zh ? '更新下载卡住或反复失败时，清空已下载的更新文件。'
            : 'Clear downloaded update files if downloads stall or keep failing.',
          action: zh ? '清空' : 'Clear',
          confirmation: zh ? '将暂停 Windows 更新和 BITS 服务，清空 SoftwareDistribution\\Download 中的缓存，再恢复服务。未完成的更新需要重新下载。'
            : 'This pauses Windows Update and BITS, clears SoftwareDistribution\\Download and restores the services. Pending updates will need to download again.',
        },
        {
          id: 'clear_print_spooler', icon: <Print20Regular />, requiresAdmin: true,
          title: zh ? '打印队列' : 'Print queue',
          description: zh ? '打印任务卡住时，清空本机打印队列。'
            : 'Clear the local queue when a print job stops responding.',
          action: zh ? '清空' : 'Clear',
          confirmation: zh ? '将暂停打印后台处理服务并清除本机队列中的所有作业，其他用户的任务也会受影响。清除后需要重新提交打印。'
            : 'This pauses Print Spooler and clears all queued jobs on this PC, including other users’ jobs. They will need to be submitted again.',
        },
      ],
    },
    {
      title: zh ? '系统完整性' : 'System integrity',
      tools: [
        {
          id: 'dism_check_health', icon: <DesktopPulse20Regular />, requiresAdmin: true,
          title: zh ? 'DISM 映像健康检查' : 'DISM /CheckHealth',
          description: zh ? '快速查看 Windows 组件存储是否已标记损坏。仅读取状态。'
            : 'Check whether Windows has flagged component store corruption. Read-only.',
          action: zh ? '检查' : 'Check',
        },
        {
          id: 'dism_restore_health', icon: <DesktopToolbox20Regular />, requiresAdmin: true,
          title: zh ? 'DISM 映像修复' : 'DISM /RestoreHealth',
          description: zh ? '扫描并修复 Windows 组件存储，可能需要联网下载文件。'
            : 'Repair the Windows component store. This may require a download.',
          action: zh ? '修复' : 'Repair',
          confirmation: zh ? 'DISM /RestoreHealth 会修改当前系统映像，可能通过 Windows 更新下载修复文件。过程可能持续数分钟，完成后建议重启。'
            : 'DISM /RestoreHealth changes the running Windows image and may download files via Windows Update. Allow several minutes and restart afterwards.',
        },
        {
          id: 'sfc_scannow', icon: <DesktopCheckmark20Regular />, requiresAdmin: true,
          title: zh ? 'SFC 系统文件修复' : 'SFC /scannow',
          description: zh ? '校验受保护的系统文件，自动替换损坏的文件。'
            : 'Scan protected Windows files and replace damaged copies.',
          action: zh ? '修复' : 'Repair',
          confirmation: zh ? 'sfc /scannow 会扫描所有受保护的系统文件并自动替换损坏的文件。开始前请保存工作，扫描可能持续数分钟。'
            : 'sfc /scannow scans all protected system files and replaces damaged copies. Save your work first. The scan may take several minutes.',
        },
      ],
    },
  ];
}

const useStyles = makeStyles({
  root: { height: '100%', display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 },
  tabs: { flexShrink: 0, flexWrap: 'wrap' },
  panel: { overflowY: 'auto', minWidth: 0, padding: '2px 3px 8px', overflowWrap: 'anywhere' },
  stack: { display: 'flex', flexDirection: 'column', gap: '14px', minWidth: 0 },
  grid: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 414px), 1fr))',
    alignItems: 'start', gap: '14px',
  },
  card: {
    padding: '18px 20px', borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow2, minWidth: 0,
    '@media (max-width: 900px)': { padding: '14px' },
  },
  heading: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 12px', marginBottom: '6px' },
  tool: {
    padding: '15px 0', borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
    ':last-child': { borderBottomStyle: 'none', paddingBottom: '3px' },
  },
  row: {
    display: 'grid', gridTemplateColumns: '36px minmax(0, 1fr) auto', gap: '8px 12px', alignItems: 'center',
    '@media (max-width: 540px)': {
      gridTemplateColumns: '36px minmax(0, 1fr)',
      '& > button': { gridColumn: '2', justifySelf: 'start' },
    },
  },
  icon: {
    width: '36px', height: '36px', display: 'grid', placeItems: 'center',
    color: tokens.colorBrandForeground1, backgroundColor: tokens.colorBrandBackground2,
    borderRadius: tokens.borderRadiusMedium,
    '&[data-locked="true"]': { color: tokens.colorNeutralForeground2, backgroundColor: tokens.colorNeutralBackground3 },
  },
  description: {
    color: tokens.colorNeutralForeground2, marginTop: '4px',
    fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200,
  },
  action: { minWidth: '76px', fontSize: tokens.fontSizeBase200, paddingInline: '12px' },
  notice: {
    display: 'flex', flexShrink: 0, alignItems: 'center', gap: '10px', color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200,
    '& > svg': { flexShrink: 0, color: tokens.colorBrandForeground1 },
  },
  form: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginTop: '16px' },
  input: { flex: '1 1 280px', minWidth: 0 },
  imagePath: {
    fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere', color: tokens.colorNeutralForeground2,
  },
  table: {
    minWidth: '610px', tableLayout: 'auto',
    '& th': { backgroundColor: tokens.colorNeutralBackground2 },
    '& td, & th': { paddingBlock: '8px', whiteSpace: 'normal', overflowWrap: 'anywhere' },
  },
  mountEntry: {
    display: 'flex', flexDirection: 'column', gap: '4px', padding: '12px',
    borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2,
  },
  point: {
    display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 12px', paddingBlock: '12px',
    borderTop: '1px solid ' + tokens.colorNeutralStroke2,
  },
  pointValue: { color: tokens.colorNeutralForeground2, fontVariantNumeric: 'tabular-nums' },
  empty: {
    padding: '26px 12px', textAlign: 'center', color: tokens.colorNeutralForeground2,
    borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2,
  },
});

const mountStateLabels: Record<MountedWim['state'], Record<Lang, string>> = {
  mounted: { zh: '已挂载', en: 'Mounted' },
  mounting: { zh: '正在挂载', en: 'Mounting' },
  remountable: { zh: '可重新挂载', en: 'Remountable' },
  invalid: { zh: '挂载无效', en: 'Invalid mount' },
  unknown: { zh: '状态未知', en: 'Unknown status' },
};

const WimInspectionCard: React.FC<{ lang: Lang }> = ({ lang }) => {
  const styles = useStyles();
  const zh = lang === 'zh';
  const [path, setPath] = useState('');
  const [report, setReport] = useState<WimInspection | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const file = path.trim().replace(/^"(.*)"$/, '$1').trim();
  const inspect = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!file || inspecting) return;
    setInspecting(true);
    setReport(null);
    setError(null);
    try {
      setReport(await api.inspectWim(file));
    } catch (failure) {
      setError(String(failure));
    } finally {
      setInspecting(false);
    }
  };

  return (
    <div className={styles.stack}>
      <section className={styles.card}>
        <div className={styles.heading}>
          <Text as="h2" size={400} weight="semibold">{zh ? '检查离线 WIM 镜像' : 'Inspect an offline WIM image'}</Text>
          <Badge appearance="tint" color="informative">{zh ? '只读' : 'Read-only'}</Badge>
        </div>
        <div className={styles.description}>
          {zh ? '读取镜像中的 Windows 版本、架构和系统挂载记录。检查时无需挂载或修改镜像。'
            : 'Read image versions, architectures and Windows mount records without mounting or modifying the image.'}
        </div>
        <form className={styles.form} onSubmit={inspect}>
          <Input
            className={styles.input}
            aria-label={zh ? 'WIM 镜像路径' : 'WIM image path'}
            placeholder={zh ? '粘贴 .wim 文件完整路径' : 'Paste the full path to a .wim file'}
            value={path}
            readOnly={inspecting}
            onChange={(_, data) => {
              setPath(data.value);
              setError(null);
              setReport(null);
            }}
          />
          <Button type="submit" appearance="primary" disabled={inspecting || !file}
            icon={inspecting ? <Spinner size="tiny" /> : <DocumentSearch20Regular />}>
            {inspecting ? (zh ? '正在读取…' : 'Reading…') : (zh ? '检查镜像' : 'Inspect image')}
          </Button>
        </form>
      </section>
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {report && (
        <>
          <section className={styles.card}>
            <div className={styles.heading}>
              <Text as="h2" size={400} weight="semibold" aria-live="polite">
                {zh ? '镜像索引' : 'Image indexes'} ({report.images.length})
              </Text>
            </div>
            <Text className={styles.imagePath} size={200} block style={{ marginBottom: 12 }}>{report.path}</Text>
            {report.images.length > 0 ? (
              <div style={{ overflowX: 'auto' }}>
                <Table className={styles.table} aria-label={zh ? '镜像索引' : 'Image indexes'}>
                  <TableHeader>
                    <TableRow>
                      <TableHeaderCell>{zh ? '索引' : 'Index'}</TableHeaderCell>
                      <TableHeaderCell>{zh ? '镜像名称' : 'Image name'}</TableHeaderCell>
                      <TableHeaderCell>{zh ? '版本' : 'Version'}</TableHeaderCell>
                      <TableHeaderCell>{zh ? '版本类型' : 'Edition'}</TableHeaderCell>
                      <TableHeaderCell>{zh ? '架构' : 'Architecture'}</TableHeaderCell>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.images.map((image) => (
                      <TableRow key={image.index}>
                        <TableCell>{image.index}</TableCell>
                        <TableCell>
                          {image.name ?? (zh ? '未命名镜像' : 'Unnamed image')}
                          {image.description && image.description !== image.name && (
                            <div className={styles.description}>{image.description}</div>
                          )}
                        </TableCell>
                        <TableCell>{image.version ?? '—'}</TableCell>
                        <TableCell>{image.edition ?? '—'}</TableCell>
                        <TableCell>{image.architecture ?? '—'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <Text>{zh ? '此文件未包含镜像索引。' : 'This file contains no image indexes.'}</Text>
            )}
          </section>
          <section className={styles.card}>
            <div className={styles.stack}>
              <Text as="h2" size={400} weight="semibold">{zh ? '系统 WIM 挂载记录' : 'System WIM mounts'}</Text>
              {report.mounts.status === 'access_denied' ? (
                <MessageBar intent="info">
                  <MessageBarBody>
                    {zh ? 'Windows 拒绝读取挂载记录。请以管理员身份运行后重新检查。'
                      : 'Windows denied access to the mount list. Run as administrator and check again.'}
                  </MessageBarBody>
                </MessageBar>
              ) : report.mounts.status === 'unavailable' ? (
                <MessageBar intent="warning"><MessageBarBody>{report.mounts.error}</MessageBarBody></MessageBar>
              ) : report.mounts.entries.length === 0 ? (
                <Text>{zh ? '系统没有报告 WIM 挂载记录。' : 'Windows reported no WIM mounts.'}</Text>
              ) : (
                report.mounts.entries.map((mount) => (
                  <div key={mount.mount_path} className={styles.mountEntry}>
                    <Text weight="semibold">
                      {mountStateLabels[mount.state][lang]} · {zh ? '索引' : 'Index'} {mount.index}
                      {' · '}{mount.read_write ? (zh ? '读写' : 'Read/write') : (zh ? '只读' : 'Read-only')}
                    </Text>
                    <Text size={200} className={styles.imagePath}>{mount.image_path}</Text>
                    <Text size={200} className={styles.imagePath}>
                      {zh ? '挂载路径' : 'Mount path'} · {mount.mount_path}
                    </Text>
                  </div>
                ))
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
};

interface RestorePointProps extends Props {
  busy: boolean;
  creating: boolean;
  setCreating: (creating: boolean) => void;
}

function RestorePoints({ lang, isAdmin, busy, creating, setCreating }: RestorePointProps) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const [points, setPoints] = useState<RestorePointInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [description, setDescription] = useState<string>();
  const [queryError, setQueryError] = useState('');
  const [createError, setCreateError] = useState('');
  const [created, setCreated] = useState<RestorePointInfo | null | undefined>();
  const name = description ?? (zh ? 'DismNext 维护前安全还原点' : 'DismNext pre-maintenance checkpoint');
  const canCreate = isAdmin && !busy && !loading && Boolean(name.trim());

  useEffect(() => {
    let ignore = false;
    setLoading(true);
    setQueryError('');
    void api.getRestorePoints().then(
      ({ points }) => { if (!ignore) setPoints(points); },
      failure => { if (!ignore) setQueryError(String(failure)); },
    ).finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; };
  }, [reload]);

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canCreate) return;
    setCreating(true);
    setCreated(undefined);
    setCreateError('');
    try {
      const result = await api.createRestorePoint(name.trim());
      // Checkpoint-Computer can exit successfully with a frequency-limit warning.
      const newPoint = result.points.find(point => point.description === name.trim()
        && !points.some(previous => previous.sequence_number === point.sequence_number));
      setCreated(!queryError && newPoint ? newPoint : null);
      setPoints(result.points);
      setQueryError('');
    } catch (failure) {
      setCreateError(String(failure));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className={styles.stack}>
      <section className={styles.card}>
        <Text as="h2" size={400} weight="semibold">{zh ? '创建系统还原点' : 'Create a system restore point'}</Text>
        <div className={styles.description}>
          {zh ? '修复前可保存系统设置。请先启用 Windows 系统保护，并单独备份个人文件。'
            : 'Save system settings before repairs. Enable Windows System Protection and back up personal files separately.'}
        </div>
        <form className={styles.form} onSubmit={create}>
          <Input
            className={styles.input}
            value={name}
            disabled={!isAdmin || creating}
            aria-label={zh ? '还原点说明' : 'Restore point description'}
            placeholder={zh ? '输入还原点说明' : 'Enter a description'}
            onChange={(_, data) => {
              setDescription(Array.from(data.value).slice(0, 96).join(''));
              setCreated(undefined);
              setCreateError('');
            }}
          />
          <Button
            type="submit" appearance="primary" disabled={!canCreate}
            icon={creating ? <Spinner size="tiny" /> : isAdmin ? <ShieldCheckmark20Regular /> : <LockClosed20Regular />}>
            {creating ? (zh ? '正在创建…' : 'Creating…') : (zh ? '创建还原点' : 'Create restore point')}
          </Button>
        </form>
      </section>
      {createError && <MessageBar intent="error"><MessageBarBody>{createError}</MessageBarBody></MessageBar>}
      {created !== undefined && (
        <MessageBar intent={created ? 'success' : 'warning'}>
          <MessageBarBody>
            {created
              ? <>{zh ? '已创建还原点' : 'Created restore point'} #{created.sequence_number} · {created.description}</>
              : (zh ? 'Windows 未返回可确认的新还原点。请刷新列表确认，并检查系统保护是否开启或近期是否已创建过还原点。'
                : 'Windows did not confirm a new restore point. Refresh the list and check System Protection or recent restore point activity.')}
          </MessageBarBody>
        </MessageBar>
      )}
      <section className={styles.card}>
        <div className={styles.heading}>
          <Text as="h2" size={400} weight="semibold">
            {zh ? '已有还原点' : 'Existing restore points'}
            {!loading && !queryError && <> ({points.length})</>}
          </Text>
          <Button appearance="subtle" style={{ marginLeft: 'auto' }}
            icon={<ArrowClockwise20Regular />} disabled={loading || creating}
            onClick={() => { setCreated(undefined); setReload(n => n + 1); }}>
            {zh ? '刷新' : 'Refresh'}
          </Button>
        </div>
        {loading ? (
          <Spinner size="small" label={zh ? '正在读取还原点…' : 'Loading restore points…'} />
        ) : queryError ? (
          <MessageBar intent="error"><MessageBarBody>{queryError}</MessageBarBody></MessageBar>
        ) : points.length === 0 ? (
          <div className={styles.empty}>
            {zh ? '没有可见的还原点。系统保护可能未开启，或当前账户没有读取权限。'
              : 'No restore points are visible. System Protection may be off or your account may lack access.'}
          </div>
        ) : points.map(point => (
          <div className={styles.point} key={point.sequence_number}>
            <Text className={styles.pointValue} size={200}>#{point.sequence_number}</Text>
            <Text style={{ flex: '1 1 200px' }} weight="semibold">
              {point.description || (zh ? '未命名还原点' : 'Unnamed restore point')}
            </Text>
            <Text className={styles.pointValue} size={200}>{point.creation_time || '—'}</Text>
          </div>
        ))}
      </section>
    </div>
  );
}

type Panel = 'tools' | 'restore' | 'wim';

export const RescueView: React.FC<Props> = ({ lang, isAdmin }) => {
  const { active, run } = useMaintenance();
  const styles = useStyles();
  const zh = lang === 'zh';
  const tabId = useId();
  const [panel, setPanel] = useState<Panel>('tools');
  const [visitedRestore, setVisitedRestore] = useState(false);
  const [creatingPoint, setCreatingPoint] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);
  const groups = repairGroups(zh, isAdmin);
  const pending = groups.flatMap(group => group.tools).find(tool => tool.id === pendingId);
  const busy = active || creatingPoint || runningId !== null;
  const locked = (tool: RepairTool) => tool.requiresAdmin && !isAdmin;

  const runTool = async (tool: RepairTool) => {
    if (busy || locked(tool) || (tool.confirmation && pendingId !== tool.id)) return;
    setPendingId(null);
    setRunningId(tool.id);
    setFailure(null);
    try {
      // The workspace maintenance bar owns progress, cancellation, output and restart guidance.
      const result = await run({ kind: 'rescue', action_id: tool.id }, tool.title);
      if (result && !result.success) setFailure({ id: tool.id, message: result.output });
    } catch (error) {
      setFailure({ id: tool.id, message: String(error) });
    } finally {
      setRunningId(null);
    }
  };

  return (
    <div className={styles.root}>
      <TabList className={styles.tabs} selectedValue={panel} aria-label={zh ? '急救选项' : 'Recovery options'}
        onTabSelect={(_, { value }) => {
          if (value === 'tools' || value === 'restore' || value === 'wim') {
            if (value === 'restore') setVisitedRestore(true);
            setPanel(value);
          }
        }}>
        <Tab id={tabId + '-tools'} aria-controls={tabId + '-tools-panel'} value="tools" icon={<Toolbox20Regular />}>
          {zh ? '修复工具' : 'Repair tools'}
        </Tab>
        <Tab id={tabId + '-restore'} aria-controls={tabId + '-restore-panel'} value="restore" icon={<History20Regular />}>
          {zh ? '系统还原点' : 'Restore points'}{creatingPoint && <Spinner size="tiny" />}
        </Tab>
        <Tab id={tabId + '-wim'} aria-controls={tabId + '-wim-panel'} value="wim" icon={<HardDrive20Regular />}>
          {zh ? '离线 WIM 镜像' : 'Offline WIM'}
        </Tab>
      </TabList>

      {!isAdmin && panel !== 'wim' && (
        <div className={styles.notice}>
          <LockClosed20Regular aria-hidden />
          <span>
            {zh ? '带锁的操作需要管理员权限。请在右上角“标准用户”菜单中选择“以管理员身份重新启动”。'
              : 'Locked actions require admin access. Open the Standard user menu at the top right and choose Restart as administrator.'}
          </span>
        </div>
      )}
      <div className={styles.panel} hidden={panel !== 'tools'} role="tabpanel"
        id={tabId + '-tools-panel'} aria-labelledby={tabId + '-tools'}>
        <div className={styles.grid}>
          {groups.map(group => (
            <section className={styles.card} key={group.title}>
              <div className={styles.heading}>
                <Text as="h2" size={400} weight="semibold">{group.title}</Text>
              </div>
              {group.tools.map(tool => (
                <div key={tool.id} className={styles.tool}>
                  <div className={styles.row}>
                    <div className={styles.icon} data-locked={locked(tool)} aria-hidden>{tool.icon}</div>
                    <div>
                      <Text weight="semibold">{tool.title}</Text>
                      <div className={styles.description}>{tool.description}</div>
                    </div>
                    <Button
                      className={styles.action}
                      appearance="secondary" disabled={busy || locked(tool)}
                      aria-label={tool.action + ' · ' + tool.title + (locked(tool) ? (zh ? '，需要管理员权限' : ', admin required') : '')}
                      title={locked(tool) ? (zh ? '需要管理员权限' : 'Administrator access required') : undefined}
                      icon={runningId === tool.id ? <Spinner size="tiny" /> : locked(tool) ? <LockClosed20Regular /> : undefined}
                      onClick={() => tool.confirmation ? setPendingId(tool.id) : void runTool(tool)}>
                      {runningId === tool.id ? (zh ? '执行中' : 'Running') : tool.action}
                    </Button>
                  </div>
                  {failure?.id === tool.id && (
                    <MessageBar intent="error" style={{ marginTop: 8, maxHeight: 150, overflow: 'auto' }}>
                      <MessageBarBody>{failure.message}</MessageBarBody>
                    </MessageBar>
                  )}
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
      <div className={styles.panel} hidden={panel !== 'restore'} role="tabpanel"
        id={tabId + '-restore-panel'} aria-labelledby={tabId + '-restore'}>
        {visitedRestore && <RestorePoints lang={lang} isAdmin={isAdmin} busy={busy}
          creating={creatingPoint} setCreating={setCreatingPoint} />}
      </div>
      <div className={styles.panel} hidden={panel !== 'wim'} role="tabpanel"
        id={tabId + '-wim-panel'} aria-labelledby={tabId + '-wim'}>
        <WimInspectionCard lang={lang} />
      </div>

      <Dialog open={Boolean(pending)} onOpenChange={(_, data) => { if (!data.open) setPendingId(null); }}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{pending?.title}</DialogTitle>
            <DialogContent>
              <div className={styles.stack}>
                <Text>{pending?.confirmation}</Text>
                <Text className={styles.description}>
                  {zh ? '开始后可以请求取消，已完成的更改会保留。'
                    : 'You can request cancellation after starting. Changes already applied will remain in effect.'}
                </Text>
              </div>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setPendingId(null)}>{zh ? '取消' : 'Cancel'}</Button>
              <Button appearance="primary" disabled={!pending || busy || locked(pending)}
                onClick={() => pending && void runTool(pending)}>
                {zh ? '确认' + (pending?.action ?? '') : pending?.action}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
