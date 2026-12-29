import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle,
  Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, MessageBar, MessageBarBody, Spinner, Switch, Text,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular, ArrowDownload20Regular, ChevronDown16Regular, ChevronRight16Regular,
  Delete16Regular, Dismiss20Regular, History24Regular,
} from '@fluentui/react-icons';
import { api, CleanupHistoryDamage, type CleanupHistory, type CleanupHistoryRecord, type CleanupHistoryRule, type Lang, formatBytes, pickText } from '../api';
import { type HistoryDays, cleanupDelta, cleanupTime, downloadCleanupHistory, summarizeCleanupHistory } from '../cleanupHistory';
import { CleanupHistoryInsights } from './CleanupHistoryInsights';
import './cleanupHistory.css';

interface Props {
  lang: Lang;
  open: boolean;
  onClose: () => void;
  onChange?: (data: CleanupHistory) => void;
}

function ruleLabel(rule: CleanupHistoryRule, lang: Lang) {
  return rule.id ? pickText(rule.name, lang) || rule.id : (lang === 'zh' ? '自定义规则' : 'Custom rule');
}

export function RuleDetails({ rule, lang }: { rule: CleanupHistoryRule; lang: Lang }) {
  const zh = lang === 'zh';
  const actions = [
    [zh ? '永久删除' : 'Permanently deleted', rule.actions.permanent_delete],
    [zh ? '移入回收站' : 'Recycled', rule.actions.recycle],
    [zh ? '卸载驱动' : 'Drivers removed', rule.actions.remove_driver],
  ] as const;
  return <div className="ch-rule">
    <div className="ch-inline ch-split">
      <Text weight="semibold">{ruleLabel(rule, lang)}</Text>
      <span className="ch-note">
        {zh ? '预估' : 'Estimated'} {formatBytes(rule.estimated_bytes)}
        {' · '}{zh ? '已处理' : 'Processed'} {formatBytes(rule.deleted_bytes)}
      </span>
    </div>
    <div className="ch-inline ch-note">
      {actions.map(([label, value]) => value.count > 0 &&
        <span key={label}>{label} {value.count.toLocaleString()} · {formatBytes(value.bytes)}</span>)}
      {!!rule.directories && <span>{zh ? '移除空目录' : 'Empty folders removed'} {rule.directories.toLocaleString()}</span>}
      {!!rule.skipped_files && <span>{zh ? '跳过' : 'Skipped'} {rule.skipped_files}</span>}
      {!!rule.failed_files && <span className="ch-failed">{zh ? '失败' : 'Failed'} {rule.failed_files}</span>}
      {!rule.deleted_files && !rule.skipped_files && !rule.failed_files && !rule.directories &&
        <span>{zh ? '无待处理文件' : 'No files to process'}</span>}
    </div>
  </div>;
}

export function CleanupHistoryRow({ record, lang, disabled, onDelete }: {
  record: CleanupHistoryRecord; lang: Lang; disabled: boolean; onDelete: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const zh = lang === 'zh';
  const when = cleanupTime(record.recorded_at, lang);
  const { rules, disk, deleted_files: done, failed_files: failed, skipped_files: skipped } = record;
  const name = rules.length ? ruleLabel(rules[0], lang) : (zh ? '清理' : 'Cleanup');
  const issues = failed > 0 || skipped > 0;
  const dirs = rules.reduce((sum, rule) => sum + (rule.directories ?? 0), 0);
  return <div className="ch-record">
    <button type="button" className="ch-row" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
      {expanded ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
      <span className="ch-identity">
        <span className="ch-inline">
          <strong title={name}>{name}</strong>
          {rules.length > 1 && <span className="ch-note">{zh ? `等 ${rules.length} 条规则` : `+ ${rules.length - 1} more`}</span>}
        </span>
        <time className="ch-note" dateTime={record.recorded_at}>
          {when} · {record.is_admin ? (zh ? '管理员' : 'Admin') : (zh ? '标准用户' : 'Standard user')}
        </time>
      </span>
      <span className="ch-figure">
        <strong>{formatBytes(record.deleted_bytes)}</strong>
        <span className="ch-note">{!done && dirs
          ? (zh ? `移除 ${dirs.toLocaleString()} 个空目录` : `${dirs.toLocaleString()} empty folders`)
          : (zh ? `已处理 ${done.toLocaleString()} 项` : `${done.toLocaleString()} processed`)}</span>
      </span>
      <span className="ch-figure">
        <strong>{cleanupDelta(disk?.delta_bytes ?? null)}</strong>
        <span className="ch-note">{zh ? '可用空间变化' : 'Free space change'}</span>
      </span>
      <Badge appearance="tint" color={failed ? 'danger' : skipped ? 'warning' : 'success'} className="ch-status">
        {issues ? (zh ? `跳过 ${skipped} · 失败 ${failed}` : `${skipped} skipped · ${failed} failed`) : (zh ? '已完成' : 'Complete')}
      </Badge>
    </button>
    {expanded && <div className="ch-expanded">
      <div className="ch-inline ch-split">
        <div className="ch-inline">
          <span>{zh ? '核对时预估' : 'Estimated'} <strong>{formatBytes(record.estimated_bytes)}</strong></span>
          <span>{disk ? `${disk.root} ${formatBytes(disk.before_bytes)} → ${formatBytes(disk.after_bytes)}`
            : (zh ? '系统盘变化未测得' : 'System drive change unavailable')}</span>
        </div>
        <Button size="small" appearance="subtle" icon={<Delete16Regular />} disabled={disabled} onClick={onDelete}>
          {zh ? '删除记录' : 'Delete record'}
        </Button>
      </div>
      {rules.map((rule, i) => <RuleDetails lang={lang} rule={rule} key={i} />)}
    </div>}
  </div>;
}

export function CleanupHistoryDialog(props: Props) {
  // A new session always reads the latest results, including those from the CLI.
  return props.open ? <HistorySession {...props} /> : null;
}

type Deletion = CleanupHistoryRecord | 'all' | { fingerprint: string };

export function HistoryFailure({ error, busy, lang, reload, onReset }: {
  error: unknown; busy: boolean; lang: Lang; reload: () => void; onReset: (fingerprint: string) => void;
}) {
  const zh = lang === 'zh';
  const damage = error instanceof CleanupHistoryDamage ? error : null;
  return <MessageBar intent="error">
    <MessageBarBody>
      {damage
        ? (zh ? '本机清理历史已损坏。可先重新读取，仍无法读取时可重置历史。'
          : 'Local cleanup history is damaged. Try reloading before resetting it.')
        : String(error)}
      {' '}<Button size="small" disabled={busy} onClick={reload}>{zh ? '重新读取' : 'Reload'}</Button>
      {damage && <> <Button size="small" disabled={busy} onClick={() => onReset(damage.fingerprint)}>
        {zh ? '重置损坏的历史' : 'Reset damaged history'}
      </Button></>}
    </MessageBarBody>
  </MessageBar>;
}

function HistorySession({ lang, onClose, onChange }: Props) {
  const zh = lang === 'zh';
  const [history, setHistory] = useState<CleanupHistory>();
  const [days, setDays] = useState<HistoryDays>(30);
  const [pending, setPending] = useState<Deletion | null>(null);
  const [busy, setBusy] = useState<'loading' | 'saving' | null>('loading');
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const notify = useRef(onChange);
  useEffect(() => { notify.current = onChange; }, [onChange]);

  useEffect(() => {
    let live = true;
    void api.getCleanupHistory().then((data) => {
      if (live) {
        setHistory(data);
        notify.current?.(data);
      }
    }, (e: unknown) => {
      if (live) {
        setHistory(undefined);
        setError(e);
      }
    })
      .finally(() => { if (live) setBusy(null); });
    return () => { live = false; };
  }, [revision]);

  const refresh = () => {
    setBusy('loading');
    setError(undefined);
    setRevision((n) => n + 1);
  };
  const save = async (request: () => Promise<CleanupHistory>) => {
    if (busy) return;
    setError(undefined);
    setBusy('saving');
    try {
      const data = await request();
      setHistory(data);
      notify.current?.(data);
    } catch (e) {
      if (e instanceof CleanupHistoryDamage) setHistory(undefined);
      setError(e);
    } finally {
      setBusy(null);
      setPending(null);
    }
  };
  const summary = useMemo(() => history && summarizeCleanupHistory(history, days), [history, days]);
  const exportReport = (format: 'md' | 'html') => {
    if (!summary) return;
    try {
      downloadCleanupHistory(summary, lang, format);
    } catch (e) {
      setError(String(e));
    }
  };
  const hasData = history && (history.records.length + history.samples.length + history.growth.length > 0);
  const hasSelection = summary && (summary.records.length + summary.trend.length + summary.growth.length > 0);
  const closeLabel = zh ? '关闭' : 'Close';
  const reloadLabel = zh ? '刷新' : 'Refresh';
  const clearLabel = zh ? '清空历史' : 'Clear history';
  const resetting = pending && pending !== 'all' && 'fingerprint' in pending;
  const confirmDeletion = (target: Deletion) => {
    if (target === 'all') return api.clearCleanupHistory();
    if ('fingerprint' in target) return api.resetDamagedCleanupHistory(target.fingerprint);
    return api.deleteCleanupHistory(target.id);
  };
  return <Dialog open onOpenChange={(_, d) => { if (!d.open && !pending && busy !== 'saving') onClose(); }}>
    <DialogSurface className="dn-dialog ch-surface" style={{ width: 'min(1020px, 96vw)', maxWidth: '96vw', maxHeight: '94vh' }}>
      <DialogBody style={{ maxHeight: 'calc(94vh - 50px)' }}>
        <DialogTitle action={<Button icon={<Dismiss20Regular />} aria-label={closeLabel} appearance="subtle"
          disabled={busy === 'saving'} onClick={onClose} />}>
          <span className="ch-inline"><History24Regular />{zh ? '清理历史' : 'Cleanup history'}</span>
        </DialogTitle>
        <DialogContent>
          <div className="ch-stack">
            {error !== undefined && <HistoryFailure error={error} busy={!!busy} lang={lang}
              reload={refresh} onReset={(fingerprint) => setPending({ fingerprint })} />}
            {!history && busy && <Spinner label={zh ? '正在读取清理历史…' : 'Loading cleanup history…'} />}
            {history && summary && <>
              <div className="ch-inline ch-split">
                <div className="dn-choices" role="group" aria-label={zh ? '时间范围' : 'Time range'}>
                  {([7, 30, 'all'] as const).map((range) => <button type="button" key={range}
                    aria-pressed={days === range} onClick={() => setDays(range)}>
                    {range === 'all' ? (zh ? '全部' : 'All')
                      : (zh ? `近 ${range} 天` : `Last ${range} days`)}
                  </button>)}
                </div>
                <div className="ch-inline">
                  <Button icon={busy ? <Spinner size="tiny" /> : <ArrowClockwise20Regular />} appearance="subtle"
                    title={reloadLabel} aria-label={reloadLabel} disabled={!!busy} onClick={refresh} />
                  <Menu>
                    <MenuTrigger disableButtonEnhancement>
                      <Button icon={<ArrowDownload20Regular />} disabled={!!busy || !hasSelection}>
                        {zh ? '导出报告' : 'Export report'} <ChevronDown16Regular />
                      </Button>
                    </MenuTrigger>
                    <MenuPopover><MenuList>
                      <MenuItem onClick={() => exportReport('md')}>Markdown (.md)</MenuItem>
                      <MenuItem onClick={() => exportReport('html')}>HTML (.html)</MenuItem>
                    </MenuList></MenuPopover>
                  </Menu>
                </div>
              </div>
              {hasSelection && <CleanupHistoryInsights key={days} summary={summary} lang={lang} />}
              {summary.records.length ? <section>
                <h3>{zh ? '执行记录' : 'Cleanup runs'} <Badge appearance="tint" color="informative">{summary.records.length}</Badge></h3>
                <p className="ch-note">{zh ? '回收站中的文件仍占用空间。其他程序的读写也会影响系统盘可用空间。'
                  : 'Recycled files still use disk space. Other disk activity can affect measured changes.'}</p>
                {summary.records.map((record) => <CleanupHistoryRow key={record.id} record={record} lang={lang}
                  disabled={!!busy} onDelete={() => setPending(record)} />)}
              </section> : <div className="ch-empty">
                <History24Regular />
                <Text size={400} weight="semibold">{zh ? '这段时间暂无清理记录' : 'No cleanups in this period'}</Text>
                <Text className="ch-note">{history.enabled
                  ? (zh ? '确认执行清理后，可在这里对比预估大小和实测变化。扫描和模拟不会计入清理次数。'
                    : 'Run a confirmed cleanup to compare estimates with measured changes. Scans and simulations do not count as cleanups.')
                  : (zh ? '重新开启记录后，新的清理结果才会保存在本机。'
                    : 'Turn recording on to save new results on this device.')}</Text>
              </div>}
            </>}
          </div>
        </DialogContent>
        {history && <DialogActions style={{ gridColumn: '1 / -1', justifySelf: 'stretch', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div className="ch-privacy">
            <Switch disabled={!!busy} checked={history.enabled} onChange={(_, d) => void save(() => api.setCleanupHistoryEnabled(d.checked))}
              label={zh ? '在本机记录清理历史和空间趋势' : 'Save local cleanup history and free space trends'} />
            <span className="ch-note">{!history.enabled
              ? (zh ? '记录已暂停，已有数据将保留。' : 'Recording paused. Existing data is retained.')
              : (zh ? '保留最近 100 次清理和 30 天空间趋势，不保存文件路径。'
                : 'Keeps the last 100 runs and 30 days of trends. File paths are not saved.')}</span>
          </div>
          <Button icon={<Delete16Regular />} appearance="subtle" disabled={!hasData || !!busy}
            onClick={() => setPending('all')}>{clearLabel}</Button>
        </DialogActions>}
      </DialogBody>
      {pending && <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) setPending(null); }}>
        <DialogSurface className="dn-dialog">
          <DialogBody>
            <DialogTitle>{resetting
              ? (zh ? '重置损坏的清理历史？' : 'Reset damaged cleanup history?')
              : pending === 'all'
              ? (zh ? '清空所有清理历史？' : 'Clear all cleanup history?')
              : (zh ? '删除这条清理记录？' : 'Delete this cleanup record?')}</DialogTitle>
            <DialogContent>
              {resetting
                ? (zh ? '将永久清除损坏文件中的所有清理记录、空间趋势和缓存观测。若原记录开关无法读取，将默认暂停记录。'
                  : 'All runs, trends and cache observations in the damaged history will be lost. Recording will pause if the previous setting is unreadable.')
                : pending === 'all'
                ? (zh ? '将删除所有日期的清理记录、空间趋势和缓存再增长数据，包括当前筛选范围以外的记录。'
                  : 'Removes all cleanup records, trends and cache observations, even outside the selected period.')
                : (zh ? `将删除 ${cleanupTime(pending.recorded_at, lang)} 的清理记录和关联的测量数据。`
                  : `Removes the cleanup on ${cleanupTime(pending.recorded_at, lang)} and its related measurements.`)}
              <Text block>{zh ? '此操作无法撤销，不会删除或恢复文件，也不影响空间分析历史。'
                : 'This cannot be undone. No files will be removed or restored. Disk analysis history is unaffected.'}</Text>
            </DialogContent>
            <DialogActions>
              <Button disabled={!!busy} onClick={() => setPending(null)}>{zh ? '取消' : 'Cancel'}</Button>
              <Button disabled={!!busy} icon={busy ? <Spinner size="tiny" /> : <Delete16Regular />}
                onClick={() => void save(() => confirmDeletion(pending))}>
                {resetting ? (zh ? '确认重置' : 'Confirm reset') : pending === 'all' ? clearLabel : (zh ? '删除记录' : 'Delete record')}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>}
    </DialogSurface>
  </Dialog>;
}
