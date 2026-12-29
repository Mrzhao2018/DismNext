import { VirtualList } from './VirtualList';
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
  Input,
  MessageBar,
  MessageBarBody,
  Select,
  Spinner,
  Text,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular,
  ArrowDownloadRegular,
  Delete16Regular,
  FolderOpen16Regular,
  Search20Regular,
} from '@fluentui/react-icons';
import { DriverBackupReport, DriverPackageInfo, Lang, api, formatBytes } from '../api';

interface Props {
  onStorageChanged?: () => void;
  lang: Lang;
  isAdmin: boolean;
}

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', gap: '12px',
    overflowY: 'auto', fontVariantNumeric: 'tabular-nums',
  },
  summaryGrid: {
    display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '10px', flexShrink: 0,
    '@media (max-width: 650px)': { gap: '5px' },
  },
  statCard: {
    display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px',
    padding: '12px 16px', borderRadius: tokens.borderRadiusLarge, cursor: 'pointer',
    font: 'inherit', textAlign: 'left', backgroundColor: tokens.colorNeutralBackground1,
    border: '1px solid transparent', color: tokens.colorNeutralForeground1,
    ':hover': { border: '1px solid ' + tokens.colorBrandStroke2 },
    '@media (max-width: 650px)': { padding: '8px' },
  },
  active: {
    border: '1px solid ' + tokens.colorBrandStroke1, color: tokens.colorBrandForeground1,
  },
  line: { display: 'flex', gap: '4px 10px', alignItems: 'center', flexWrap: 'wrap', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  listCard: {
    flex: '1 0 230px', borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1, overflow: 'hidden',
    display: 'flex', flexDirection: 'column',
  },
  toolbar: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px', padding: '12px 16px',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
  },
  row: {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px', flexWrap: 'wrap',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
    ':hover': { backgroundColor: tokens.colorNeutralBackground2 },
  },
  profile: { display: 'flex', flexDirection: 'column', gap: '3px', flex: '1 1 230px', minWidth: 0, overflowWrap: 'anywhere' },
  details: {
    fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200, color: tokens.colorNeutralForeground3,
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', listStylePosition: 'inside',
    cursor: 'pointer', ':hover': { color: tokens.colorBrandForeground1 },
  },
  path: {
    fontFamily: tokens.fontFamilyMonospace, color: tokens.colorNeutralForeground2,
    overflowWrap: 'anywhere', userSelect: 'text',
  },
  backup: {
    display: 'flex', alignItems: 'center', flexWrap: 'wrap', padding: '12px 16px', gap: '8px 12px',
    borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralBackground1,
  },
  review: {
    display: 'flex', flexDirection: 'column', padding: '10px 12px', marginTop: '8px',
    borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2,
    gap: '4px', overflowWrap: 'anywhere',
  },
});
export const DriverView: React.FC<Props> = ({ lang, isAdmin, onStorageChanged }) => {
  const styles = useStyles();
  const zh = lang === 'zh';
  const [drivers, setDrivers] = useState<DriverPackageInfo[]>([]);
  const [totalBytes, setTotalBytes] = useState(0);
  const [outdatedCount, setOutdatedCount] = useState(0);
  const [outdatedBytes, setOutdatedBytes] = useState(0);
  const [backupDir, setBackupDir] = useState('');
  const [loading, setLoading] = useState(true);
  const [filterMode, setFilterMode] = useState<'all' | 'outdated' | 'selected'>('all');
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const deferredSearch = React.useDeferredValue(search);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [backupReport, setBackupReport] = useState<DriverBackupReport | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [removal, setRemoval] = useState<DriverPackageInfo[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const busy = loading || !!busyAction;

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.getDrivers();
      setDrivers(res.drivers);
      setSelected((previous) => new Set(res.drivers.filter((d) => previous.has(d.published_name)).map((d) => d.published_name)));
      setTotalBytes(res.total_bytes);
      setOutdatedCount(res.outdated_count);
      setOutdatedBytes(res.outdated_bytes);
      setBackupDir((previous) => previous || res.default_backup_dir);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    drivers.forEach((d) => {
      counts.set(d.class_name, (counts.get(d.class_name) || 0) + 1);
    });
    return Array.from(counts.entries()).filter(([name]) => name).sort((a, b) => b[1] - a[1]);
  }, [drivers]);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return drivers.filter((d) => {
      if (filterMode === 'outdated' && !d.is_outdated_duplicate) return false;
      if (filterMode === 'selected' && !selected.has(d.published_name)) return false;
      if (category && d.class_name !== category) return false;
      if (!q) return true;
      return (
        d.published_name.toLowerCase().includes(q) ||
        d.original_name.toLowerCase().includes(q) ||
        d.provider.toLowerCase().includes(q) ||
        d.class_name.toLowerCase().includes(q) ||
        d.version.toLowerCase().includes(q) ||
        d.signer_name.toLowerCase().includes(q)
      );
    });
  }, [drivers, filterMode, deferredSearch, category, selected]);

  const toggleSelect = (pubName: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(pubName)) next.delete(pubName);
      else next.add(pubName);
      return next;
    });
  };

  const handleExport = async (selectedOnly: boolean) => {
    if (busy) return;
    if (!backupDir.trim()) {
      setErrorMsg(lang === 'zh' ? '请填写有效的备份目标路径' : 'Please enter a valid backup path');
      return;
    }
    const targetList = selectedOnly ? Array.from(selected) : null;
    if (selectedOnly && (!targetList || targetList.length === 0)) return;
    setBusyAction('export');
    setSkipped([]);
    setErrorMsg(null);
    setNotice(null);
    try {
      const rep = await api.exportDrivers(backupDir.trim(), targetList);
      setBackupReport(rep);
      setNotice(
        lang === 'zh'
          ? `已成功导出 ${rep.exported_count} 个驱动程序（${formatBytes(rep.total_bytes)}）至 ${rep.target_dir}，并生成一键还原脚本 Restore-Drivers.cmd。`
          : `Exported ${rep.exported_count} driver package(s) (${formatBytes(rep.total_bytes)}) to ${rep.target_dir}.`
      );
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteDrivers = async () => {
    if (busy || !isAdmin || !removal.length || removal.some((driver) =>
      !drivers.includes(driver) || !driver.is_outdated_duplicate || driver.cleanup_status !== 'candidate')) return;
    const names = removal.map((driver) => driver.published_name);
    setBusyAction('delete');
    setSkipped([]);
    setBackupReport(null);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await api.deleteDrivers(names);
      if (res.deleted?.length) onStorageChanged?.();
      setDrivers(res.drivers);
      setTotalBytes(res.total_bytes);
      setOutdatedCount(res.outdated_count);
      setOutdatedBytes(res.outdated_bytes);
      setSelected((prev) => {
        const next = new Set(prev);
        names.forEach((n) => next.delete(n));
        return next;
      });
      const okCount = res.deleted?.length ?? 0;
      const errCount = res.errors?.length ?? 0;
      setSkipped(res.errors ?? []);
      setNotice(zh ? `已移除 ${okCount} 个旧驱动包，未移除 ${errCount} 个。` : `${okCount} packages removed, ${errCount} skipped.`);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusyAction(null);
      setRemoval([]);
    }
  };

  const outdated = drivers.filter((driver) => driver.is_outdated_duplicate && driver.cleanup_status === 'candidate');
  const selectedBytes = drivers.reduce((sum, driver) => sum + (selected.has(driver.published_name) ? driver.size_bytes : 0), 0);
  const summaries = [
    { id: 'all', label: zh ? '第三方驱动包' : 'All packages', count: drivers.length, size: totalBytes },
    { id: 'outdated', label: zh ? '重复旧版本' : 'Superseded', count: outdatedCount, size: outdatedBytes },
    { id: 'selected', label: zh ? '已勾选备份' : 'Selected', count: selected.size, size: selectedBytes },
  ] as const;
  const searchLabel = zh ? '搜索 INF、厂商、版本或签名' : 'Search INF, vendor, version or signer';
  const backupLabel = zh ? '备份目录' : 'Backup folder';
  const clearFilters = () => {
    setSearch('');
    setCategory('');
    setFilterMode('all');
  };

  return (
    <div className={styles.root}>
      {errorMsg && <MessageBar intent="error"><MessageBarBody>{errorMsg}</MessageBarBody></MessageBar>}
      {notice && (
        <MessageBar intent={skipped.length ? 'warning' : 'success'}>
          <MessageBarBody>
            <div className={styles.line} style={{ overflowWrap: 'anywhere' }}>
              <span>{notice}</span>
              {backupReport && (
                <Button size="small" appearance="subtle" icon={<FolderOpen16Regular />}
                  onClick={() => { void api.revealInExplorer(backupReport.manifest_path).catch((error) => setErrorMsg(String(error))); }}>
                  {zh ? '打开备份目录' : 'Show backup'}
                </Button>
              )}
            </div>
            {skipped.length > 0 && <details>
              <summary className={styles.details}>{zh ? '查看未移除原因' : 'Show skipped packages'}</summary>
              {skipped.map((message, index) => <Text key={index} size={200} block>{message}</Text>)}
            </details>}
          </MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.summaryGrid} role="group" aria-label={zh ? '驱动筛选' : 'Filter drivers'}>
        {summaries.map(({ id, label, count, size }) => (
          <button type="button" key={id} aria-pressed={filterMode === id}
            className={mergeClasses(styles.statCard, filterMode === id && styles.active)}
            onClick={() => setFilterMode(id)}>
            <Text size={200} weight="semibold">{label}</Text>
            <span className={styles.line}>
              <Text size={500} weight="bold">{loading ? '—' : count}</Text>
              {!loading && <Text size={200} className={styles.muted}>{formatBytes(size)}</Text>}
            </span>
          </button>
        ))}
      </div>
      <div className={styles.listCard}>
        <div className={styles.toolbar}>
          <Input contentBefore={<Search20Regular />} aria-label={searchLabel} placeholder={searchLabel}
            value={search} onChange={(_, d) => setSearch(d.value)}
            style={{ minWidth: 0, flex: '1 1 215px' }} />
          <Select aria-label={zh ? '设备类别' : 'Device class'} value={category} onChange={(_, d) => setCategory(d.value)}
            style={{ maxWidth: 'min(220px, 100%)' }}>
            <option value="">{zh ? '全部设备类别' : 'All device classes'}</option>
            {categories.map(([name, count]) => <option key={name} value={name}>{name} ({count})</option>)}
          </Select>
          <Button icon={<ArrowClockwise20Regular />} disabled={busy} onClick={() => void load()}>
            {zh ? '刷新' : 'Refresh'}
          </Button>
          {!!outdated.length && (isAdmin ? (
            <Button icon={<Delete16Regular />} disabled={busy} onClick={() => setRemoval(outdated)}>
              {zh ? '核对全部旧包' : 'Review all old packages'} ({outdated.length})
            </Button>
          ) : <Text size={200} className={styles.muted}>{zh ? '卸载旧包需管理员权限' : 'Removal requires admin access'}</Text>)}
        </div>
        {loading ? (
          <div style={{ paddingTop: 32 }}>
            <Spinner label={zh ? '正在读取驱动仓库…' : 'Loading DriverStore…'} />
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 20 }} className={styles.line}>
            <Text className={styles.muted}>{zh ? '当前筛选下没有匹配的驱动包。' : 'No matching driver packages.'}</Text>
            {(filterMode !== 'all' || search || category) && <Button size="small" appearance="subtle" onClick={clearFilters}>
              {zh ? '清除筛选' : 'Clear filters'}
            </Button>}
          </div>
        ) : (
          <VirtualList rows={filtered} key={filterMode + ':' + category + ':' + deferredSearch}
            getKey={(driver) => driver.published_name} gap={0} label={zh ? '驱动包' : 'Driver packages'} renderRow={(driver) => (
              <div className={styles.row}>
                <Checkbox aria-label={driver.published_name} checked={selected.has(driver.published_name)}
                  disabled={busy} onChange={() => toggleSelect(driver.published_name)} />
                <div className={styles.profile}>
                  <div className={styles.line}>
                    <Text weight="semibold">{driver.original_name || driver.published_name}</Text>
                    <Text size={200} className={styles.muted}>{driver.class_name}</Text>
                    {driver.is_outdated_duplicate && (
                      <Badge appearance="tint" color="warning">
                        {zh ? '已有新版' : 'Superseded by'} {driver.newer_version}
                      </Badge>
                    )}
                    {driver.cleanup_status === 'in_use' && <Text size={200} className={styles.muted}>
                      {zh ? '设备使用中' : 'In use by a device'}
                    </Text>}
                    {driver.cleanup_status === 'unknown' && <Text size={200} className={styles.muted}>
                      {zh ? '无法判断是否可清理' : 'Cleanup eligibility unknown'}
                    </Text>}
                  </div>
                  <details>
                    <summary className={styles.details} title={driver.repo_path}>
                      {[driver.published_name, driver.provider, driver.version, driver.date].filter(Boolean).join(' · ')}
                    </summary>
                    <Text size={200} block>{zh ? '签名者' : 'Signer'} · {driver.signer_name || '—'}</Text>
                    <Text size={200} block className={styles.path}>{driver.repo_path}</Text>
                  </details>
                </div>
                <div className={styles.line} style={{ marginLeft: 'auto' }}>
                  <Text weight="semibold">{formatBytes(driver.size_bytes)}</Text>
                  <Button size="small" appearance="subtle" icon={<FolderOpen16Regular />} title={driver.repo_path}
                    onClick={() => { void api.revealInExplorer(driver.repo_path).catch((error) => setErrorMsg(String(error))); }}>
                    {zh ? '目录' : 'Folder'}
                  </Button>
                  {driver.is_outdated_duplicate && driver.cleanup_status === 'candidate' && (
                    <Button size="small" icon={<Delete16Regular />} disabled={busy || !isAdmin}
                      onClick={() => setRemoval([driver])}>
                      {zh ? '卸载旧包' : 'Remove'}
                    </Button>
                  )}
                </div>
              </div>
            )} />
        )}
      </div>

      <div className={styles.backup}>
        <Text weight="semibold">{backupLabel}</Text>
        <Input value={backupDir} aria-label={backupLabel} title={backupDir} disabled={busy}
          onChange={(_, d) => setBackupDir(d.value)} style={{ minWidth: 0, flex: '1 1 200px' }}
          placeholder="C:\DismNext_DriverBackup" />
        {selected.size > 0 && <Button size="small" appearance="subtle" disabled={busy} onClick={() => setSelected(new Set())}>
          {zh ? '清空选择' : 'Clear selection'}
        </Button>}
        <Button appearance={selected.size > 0 ? 'outline' : 'primary'} disabled={busy || !drivers.length}
          icon={busyAction === 'export' ? <Spinner size="tiny" /> : <ArrowDownloadRegular />}
          onClick={() => void handleExport(false)}>
          {zh ? '备份全部' : 'Back up all'}
        </Button>
        <Button appearance={selected.size > 0 ? 'primary' : 'outline'} disabled={busy || !selected.size}
          onClick={() => void handleExport(true)}>
          {zh ? '备份勾选' : 'Back up selected'} ({selected.size})
        </Button>
      </div>

      <Dialog open={!!removal.length} onOpenChange={(_, d) => { if (!d.open && !busy) setRemoval([]); }}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{zh ? '确认卸载旧版本驱动？' : 'Confirm driver removal'}</DialogTitle>
            <DialogContent>
              <Text block>
                {zh ? '将通过 Windows pnputil 移除以下旧驱动包。请先检查设备使用情况和备份。'
                  : 'Windows pnputil will remove the following driver packages. Check device usage and backups first.'}
              </Text>
              <Text block weight="semibold">
                {removal.length} {zh ? '个驱动包' : 'packages'} · {formatBytes(removal.reduce((sum, d) => sum + d.size_bytes, 0))}
              </Text>
              {removal.map((driver) => <div key={driver.published_name} className={styles.review}>
                <Text weight="semibold">{driver.original_name} · {driver.published_name}</Text>
                <Text size={200}>{driver.provider} · {driver.version} → {driver.newer_version}</Text>
              </div>)}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" disabled={busy} onClick={() => setRemoval([])}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button appearance="primary" disabled={busy || !isAdmin} onClick={() => void handleDeleteDrivers()}>
                {busyAction === 'delete' ? (zh ? '正在卸载…' : 'Removing…') : (zh ? '确认卸载' : 'Confirm removal')}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
