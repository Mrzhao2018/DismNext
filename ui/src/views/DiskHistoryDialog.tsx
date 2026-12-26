import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle,
  Field, Input, MessageBar, MessageBarBody, Select, Spinner, Tab, TabList, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  ArrowDownload20Regular, ArrowTrendingLines20Regular, Delete16Regular, FolderOpen16Regular,
  History24Regular, Search20Regular,
} from '@fluentui/react-icons';
import { api, formatBytes, type DiskChange, type DiskComparison, type DiskHistoryItem, type Lang } from '../api';
import {
  changeDescription, changeLabel, changeRank, comparisonWarnings, diskComparisonMarkdown,
  historyAbsolutePath, historyTime, selectHistory, sortedChanges, trendSeries,
} from '../diskHistory';
import { VirtualList } from './VirtualList';

interface Props {
  lang: Lang;
  initialId?: string;
  targetPath: string;
  onClose: () => void;
  onCapture: (path: string) => void;
  onRule: (id: string) => void;
}

const useStyles = makeStyles({
  stack: { display: 'flex', flexDirection: 'column', gap: '14px', minWidth: 0, paddingTop: '4px' },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200 },
  selectors: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1.25fr) repeat(2, minmax(0, 1fr))',
    gap: '12px',
    '& .fui-Field': { gridTemplateColumns: 'minmax(0, 1fr)' },
    '& select': { textOverflow: 'ellipsis' },
    '@media (min-width: 601px) and (max-width: 920px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
    '@media (max-width: 600px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
  },
  rootField: {
    minWidth: 0,
    '@media (max-width: 920px)': { gridColumn: '1 / -1' },
  },
  summary: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 166px), 1fr))', gap: '12px 20px',
    borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorBrandBackground2,
    padding: '14px 18px', fontVariantNumeric: 'tabular-nums',
    '& > div': { display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '4px' },
  },
  empty: {
    display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center',
    gap: '12px', padding: '32px 18px', overflowWrap: 'anywhere',
    backgroundColor: tokens.colorNeutralBackground2, borderRadius: tokens.borderRadiusLarge,
    '& > svg': {
      color: tokens.colorBrandForeground1, backgroundColor: tokens.colorBrandBackground2,
      padding: '14px', borderRadius: '50%', boxSizing: 'content-box',
    },
  },
  path: { fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere', minWidth: 0 },
  rows: {
    display: 'flex', flexDirection: 'column', height: 'clamp(184px, 34vh, 420px)',
    borderRadius: tokens.borderRadiusMedium, overflow: 'hidden',
  },
  row: {
    display: 'grid', alignItems: 'center', gap: '8px', padding: '8px 12px',
    gridTemplateColumns: 'minmax(0, 1fr) 96px 96px 110px 94px',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke3, fontVariantNumeric: 'tabular-nums',
    ':hover': { backgroundColor: tokens.colorNeutralBackground2 },
    fontSize: tokens.fontSizeBase200,
    '@media (min-width: 451px) and (max-width: 760px)': {
      gridTemplateColumns: 'repeat(3, minmax(0, 1fr)) 78px', gap: '4px', padding: '8px',
    },
    '@media (max-width: 450px)': {
      gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '4px', padding: '8px',
    },
  },
  first: {
    minWidth: 0,
    '@media (max-width: 760px)': { gridColumn: '1 / -1' },
  },
  controls: {
    display: 'flex', gap: '4px', justifyContent: 'flex-end',
    '@media (max-width: 450px)': { gridColumn: '1 / -1' },
  },
  spark: {
    backgroundColor: tokens.colorNeutralBackground4, borderRadius: '4px', overflow: 'hidden',
    height: '4px', marginTop: '4px',
  },
  trendRow: {
    display: 'grid', gridTemplateColumns: 'minmax(180px, 250px) minmax(0, 1fr) 100px',
    gap: '8px', alignItems: 'center', fontVariantNumeric: 'tabular-nums', fontSize: tokens.fontSizeBase200,
    '@media (max-width: 590px)': { gridTemplateColumns: 'minmax(0, 1fr) 90px' },
  },
  trendTime: {
    display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center',
    '@media (max-width: 590px)': { gridColumn: '1 / -1' },
  },
});

// An in-flight response must never populate a different pair or its export.
function useHistoryRequest<T>(request: (() => Promise<T>) | null) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{
    request: () => Promise<T>; version: number; data?: T; error?: string;
  }>();
  useEffect(() => {
    if (!request) return;
    let active = true;
    request().then(
      (data) => { if (active) setResult({ request, version, data }); },
      (error: unknown) => { if (active) setResult({ request, version, error: String(error) }); }
    );
    return () => { active = false; };
  }, [request, version]);
  const current = result?.request === request && result.version === version ? result : undefined;
  return { data: current?.data, error: current?.error, retry: () => setVersion((n) => n + 1) };
}

function Loading({ lang, error, retry }: { lang: Lang; error?: string; retry: () => void }) {
  return error ? (
    <MessageBar intent="error">
      <MessageBarBody>
        {error}{' '}<Button size="small" onClick={retry}>{lang === 'zh' ? '重试' : 'Retry'}</Button>
      </MessageBarBody>
    </MessageBar>
  ) : <Spinner size="small" label={lang === 'zh' ? '正在读取记录…' : 'Loading history…'} />;
}

function exportReport(data: DiskComparison, lang: Lang) {
  const blob = new Blob([diskComparisonMarkdown(data, lang)], { type: 'text/markdown;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'dismnext-disk-' + data.after.recorded_at.slice(0, 19).replace(/[^0-9-]/g, '-') + '.md';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function Trend({ history, data, path, lang, onRoot }: {
  history: DiskHistoryItem[]; data: DiskComparison; path: string; lang: Lang; onRoot: () => void;
}) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const root = data.after.root_id;
  const load = useCallback(() => api.diskHistoryTrend(root, path), [root, path]);
  const query = useHistoryRequest(path ? load : null);
  if (path && !query.data) return <Loading lang={lang} {...query} />;
  const series = trendSeries(history, query.data?.points);
  const maximum = Math.max(1, ...series.map((sample) => sample.bytes ?? 0));
  return (
    <div className={styles.stack}>
      <div className={styles.line}>
        <Text weight="semibold" className={styles.path}>{path || data.after.root_path}</Text>
        {path && <Button size="small" onClick={onRoot}>{zh ? '查看根目录趋势' : 'Show root trend'}</Button>}
        <Text className={styles.muted}>{zh ? '按扫描时间从早到晚 · 逻辑大小' : 'Oldest to newest · logical size'}</Text>
      </div>
      {series.map(({ item, bytes }) => (
        <div key={item.id} className={styles.trendRow}>
          <div className={styles.trendTime}>
            {historyTime(item, lang)}
            {item.id === data.before.id && <Badge size="small" appearance="outline">{zh ? '上次' : 'Earlier'}</Badge>}
            {item.id === data.after.id && <Badge size="small" appearance="tint">{zh ? '本次' : 'Later'}</Badge>}
            {item.unreadable > 0 && <Badge size="small" appearance="tint" color="warning">
              {item.unreadable} {zh ? '项无法读取' : 'unreadable'}
            </Badge>}
          </div>
          <div aria-hidden className={styles.spark} style={{ height: 10, margin: 0 }}>
            {bytes !== null && <div style={{
              width: 100 * bytes / maximum + '%', height: '100%',
              backgroundColor: item.id === data.after.id ? tokens.colorBrandBackground : tokens.colorBrandBackground2Pressed,
            }} />}
          </div>
          <span style={{ textAlign: 'right' }}>{bytes === null ? (zh ? '未见' : 'Not seen') : formatBytes(bytes)}</span>
        </div>
      ))}
    </div>
  );
}

type Panel = 'folders' | 'files' | 'trend';

function Results({ data, history, lang, onRule }: {
  data: DiskComparison; history: DiskHistoryItem[]; lang: Lang; onRule: Props['onRule'];
}) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const [panel, setPanel] = useState<Panel>('folders');
  const [trendPath, setTrendPath] = useState('');
  const [search, setSearch] = useState('');
  const [decreasesFirst, setDecreasesFirst] = useState(false);
  const [error, setError] = useState('');
  const files = panel === 'files';
  const rows = useMemo(() => sortedChanges(
    files ? data.large_files : data.directories, !files && decreasesFirst
  ), [data, files, decreasesFirst]);
  const term = search.trim().toLowerCase();
  const filtered = useMemo(() => rows.filter((row) => row.path.toLowerCase().includes(term)), [rows, term]);
  const maximum = Math.max(1, ...rows.map((row) => Math.abs(changeRank(row))));
  const size = (bytes: number | null) => bytes === null ? (zh ? '未见' : 'Not seen') : formatBytes(bytes);
  const openFolder = zh ? '在资源管理器中定位' : 'Reveal in Explorer';
  const showTrend = zh ? '查看目录趋势' : 'View folder trend';
  const showRule = zh ? '查看清理规则' : 'View cleanup rule';
  const label = files ? (zh ? '新上榜大文件' : 'Newly listed files') : (zh ? '目录变化' : 'Folder changes');

  async function reveal(path: string) {
    setError('');
    try {
      const result = await api.revealInExplorer(path);
      if (!result.ok) setError(zh ? '无法定位此路径。' : 'The path is unavailable.');
    } catch (e) {
      setError(String(e));
    }
  }

  function renderRow(row: DiskChange) {
    const rank = changeRank(row);
    const absolute = row.after_bytes === null ? null : historyAbsolutePath(data.after.root_path, row.path);
    const color = rank > 0 ? tokens.colorPaletteDarkOrangeForeground1 : tokens.colorBrandForeground1;
    const ruleId = row.rule_id;
    return (
      <div className={styles.row}>
        <div className={styles.first}>
          <div className={styles.path}>{row.path}</div>
          {ruleId && <Button size="small" appearance="transparent" title={ruleId}
            style={{ paddingLeft: 0, color: tokens.colorBrandForeground1 }} onClick={() => onRule(ruleId)}>
            {showRule}
          </Button>}
        </div>
        <span style={{ textAlign: 'right' }}>{size(row.before_bytes)}</span>
        <span style={{ textAlign: 'right' }}>{size(row.after_bytes)}</span>
        <div style={{ textAlign: 'right', color, fontWeight: 600 }}>
          {changeDescription(row, lang)}
          <div aria-hidden className={styles.spark}>
            <div style={{ height: '100%', width: 100 * Math.abs(rank) / maximum + '%', backgroundColor: color }} />
          </div>
        </div>
        <div className={styles.controls}>
          {!files && <Button size="small" appearance="subtle" icon={<ArrowTrendingLines20Regular />} title={showTrend}
            aria-label={showTrend + ' · ' + row.path} onClick={() => { setTrendPath(row.path); setPanel('trend'); }} />}
          {absolute && <Button size="small" appearance="subtle" icon={<FolderOpen16Regular />} title={openFolder}
            aria-label={openFolder + ' · ' + row.path} onClick={() => void reveal(absolute)} />}
        </div>
      </div>
    );
  }

  return <>
    <TabList size="small" className={styles.line} selectedValue={panel} aria-label={zh ? '空间变化' : 'Space changes'}
      onTabSelect={(_, { value }) => { setPanel(value as Panel); setSearch(''); setError(''); }}>
      <Tab value="folders">{zh ? '目录变化' : 'Folder changes'} ({data.directory_changes})</Tab>
      <Tab value="files">{zh ? '新上榜大文件' : 'Newly listed files'} ({data.large_file_changes})</Tab>
      <Tab value="trend">{zh ? '历史趋势' : 'Trend'} ({history.length})</Tab>
    </TabList>
    {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
    {panel === 'trend' ? (
      <Trend history={history} path={trendPath} lang={lang} data={data} onRoot={() => setTrendPath('')} />
    ) : rows.length === 0 ? (
      <div className={styles.empty}>{files
        ? (zh ? '没有新上榜的大文件。' : 'No newly listed large files.')
        : (zh ? '没有记录到目录变化。' : 'No folder changes were recorded.')}</div>
    ) : (
      <>
        <div className={styles.line}>
          <Input size="small" contentBefore={<Search20Regular />} value={search}
            aria-label={zh ? '筛选路径' : 'Filter paths'} placeholder={zh ? '筛选路径' : 'Filter paths'}
            onChange={(_, value) => setSearch(value.value)} />
          {!files && <Select size="small" aria-label={zh ? '排序' : 'Sort'}
            value={decreasesFirst ? 'loss' : 'growth'} onChange={(_, { value }) => setDecreasesFirst(value === 'loss')}>
            <option value="growth">{zh ? '增长优先' : 'Largest increases'}</option>
            <option value="loss">{zh ? '减少优先' : 'Largest decreases'}</option>
          </Select>}
          <span className={styles.muted}>
            {zh ? '显示' : 'Showing'} {filtered.length} / {files ? data.large_file_changes : data.directory_changes}
            {files && ' · ≥ 100 MiB'}
          </span>
        </div>
        <div className={styles.rows}>
          <div className={styles.row} style={{ backgroundColor: tokens.colorNeutralBackground2, fontWeight: 600 }}>
            <span className={styles.first}>{zh ? '相对路径' : 'Relative path'}</span>
            <span style={{ textAlign: 'right' }}>{zh ? '上次' : 'Earlier'}</span>
            <span style={{ textAlign: 'right' }}>{zh ? '本次' : 'Later'}</span>
            <span style={{ textAlign: 'right' }}>{zh ? '变化' : 'Change'}</span>
            <span className={styles.controls}>{zh ? '操作' : 'Actions'}</span>
          </div>
          {filtered.length ? (
            <VirtualList key={panel + term + decreasesFirst} rows={filtered} getKey={(row) => row.path}
              label={label} renderRow={renderRow} estimate={44} gap={0} />
          ) : <div className={styles.empty}>{zh ? '没有匹配的路径。' : 'No matching paths.'}</div>}
        </div>
      </>
    )}
  </>;
}

export function DiskHistoryDialog({ lang, initialId, targetPath, onClose, onCapture, onRule }: Props) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const [afterId, setAfterId] = useState(initialId);
  const [beforeId, setBeforeId] = useState<string>();
  const [pending, setPending] = useState<DiskHistoryItem>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listing = useHistoryRequest(api.listDiskHistory);
  const { history, earlier, groups, after, before } = useMemo(() =>
    selectHistory(listing.data?.items ?? [], targetPath, afterId, beforeId),
  [listing.data, targetPath, afterId, beforeId]);
  const load = useMemo(() => before && after
    ? () => api.compareDiskHistory(before.id, after.id)
    : null, [before, after]);
  const comparison = useHistoryRequest(load);
  const data = comparison.data;
  const root = after?.root_path ?? targetPath.trim();
  const retention = zh
    ? '记录保存在本机，包含文件夹路径和 ≥ 100 MiB 大文件路径。每个位置仅保留最近 10 次记录。'
    : 'Records stay on this device and include folder paths and paths of files ≥ 100 MiB. Only the latest 10 scans per location are kept.';

  async function remove() {
    if (!pending || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.deleteDiskHistory(pending.id);
      if (!result.ok) throw new Error(zh ? '无法删除这条记录。' : 'Could not delete this record.');
      const remaining = history.filter((item) => item.id !== pending.id);
      const keepPair = pending.id !== after?.id && earlier.some((item) => item.id !== pending.id);
      setAfterId(keepPair ? after?.id : remaining[0]?.id);
      setBeforeId(undefined);
      setPending(undefined);
      listing.retry();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function picker(isBefore: boolean) {
    const label = isBefore ? (zh ? '上次扫描' : 'Earlier scan') : (zh ? '本次扫描' : 'Later scan');
    const active = isBefore ? before : after;
    const choices = isBefore ? earlier : history;
    const removeText = zh ? '删除' + label + '记录' : 'Delete ' + label.toLowerCase() + ' record';
    return (
      <div style={{ display: 'flex', gap: 4, alignItems: 'flex-end', minWidth: 0 }}>
        <Field label={label} style={{ minWidth: 0, flex: 1 }}>
          <Select value={active?.id ?? ''} disabled={!choices.length}
            onChange={(_, { value }) => {
              if (isBefore) setBeforeId(value);
              else { setAfterId(value); setBeforeId(undefined); }
            }}>
            {!choices.length && <option value="">{zh ? '暂无更早记录' : 'No earlier scans'}</option>}
            {choices.map((item, index) => <option key={item.id} value={item.id}
              disabled={!isBefore && index === choices.length - 1 && choices.length > 1}>
              {historyTime(item, lang)} · {formatBytes(item.total_bytes)}
            </option>)}
          </Select>
        </Field>
        <Button appearance="subtle" icon={<Delete16Regular />} disabled={!active} title={removeText} aria-label={removeText}
          onClick={() => { setError(''); setPending(active); }} />
      </div>
    );
  }

  const delta = after && before ? after.total_bytes - before.total_bytes : 0;
  return (
    <Dialog open onOpenChange={(_, { open }) => { if (!open && !pending) onClose(); }}>
      <DialogSurface style={{ width: after ? 'min(1100px, 96vw)' : 'min(620px, 96vw)', maxWidth: '96vw', maxHeight: '94vh' }}>
        <DialogBody style={{ maxHeight: 'calc(94vh - 50px)' }}>
          <DialogTitle>{zh ? '空间变化' : 'Space changes'}</DialogTitle>
          <DialogContent>
            <div className={styles.stack}>
              {!listing.data ? <Loading lang={lang} {...listing} /> : after ? (
                <>
                  <div className={styles.selectors}>
                    <Field label={zh ? '扫描位置与权限' : 'Location and access'} className={styles.rootField}>
                      <Select value={after.root_id} title={root} onChange={(_, { value }) => {
                        setAfterId(groups.get(value)?.[0]?.id);
                        setBeforeId(undefined);
                      }}>
                        {[...groups].map(([id, group]) => (
                          <option value={id} key={id}>
                            {group[0].root_path} · {group[0].is_admin
                              ? (zh ? '管理员' : 'Admin') : (zh ? '标准用户' : 'Standard')} ({group.length})
                          </option>
                        ))}
                      </Select>
                    </Field>
                    {picker(true)}
                    {picker(false)}
                  </div>
                  {!before ? (
                    <div className={styles.empty}>
                      <History24Regular />
                      <Text size={500} weight="semibold">{zh ? '已记录首次扫描' : 'First scan saved'}</Text>
                      <span className={styles.path}>{root} · {formatBytes(after.total_bytes)}</span>
                      <Text>{zh
                        ? '以相同权限再次扫描此位置，即可对比目录和大文件变化。'
                        : 'Scan this location again with the same access level to compare folders and large files.'}</Text>
                      {after.unreadable > 0 && <Badge appearance="tint" color="warning">
                        {after.unreadable} {zh ? '项无法读取' : 'unreadable entries'}
                      </Badge>}
                    </div>
                  ) : !data ? <Loading lang={lang} {...comparison} /> : (
                    <>
                      <div className={styles.summary}>
                        <div>
                          <Text block className={styles.muted}>{zh ? '逻辑大小变化' : 'Logical size change'}</Text>
                          <Text size={600} weight="bold" style={{ color: delta > 0
                            ? tokens.colorPaletteDarkOrangeForeground1 : tokens.colorBrandForeground1 }}>
                            {changeLabel(delta)}
                          </Text>
                        </div>
                        <div>
                          <Text block className={styles.muted}>{zh ? '总大小' : 'Total size'}</Text>
                          <Text weight="semibold">{formatBytes(before.total_bytes)} → {formatBytes(after.total_bytes)}</Text>
                        </div>
                        <div>
                          <Text block className={styles.muted}>{zh ? '文件数' : 'Files'}</Text>
                          <Text weight="semibold">{before.total_files.toLocaleString()} → {after.total_files.toLocaleString()}</Text>
                        </div>
                        <div>
                          <Text block className={styles.muted}>{zh ? '无法读取' : 'Unreadable'}</Text>
                          <Text weight="semibold">{before.unreadable} → {after.unreadable}</Text>
                        </div>
                      </div>
                      <Results key={before.id + ':' + after.id} history={history} data={data} lang={lang} onRule={onRule} />
                      <div className={styles.muted}>
                        {comparisonWarnings(data, lang).map((note) => <div key={note}>{note}</div>)}
                      </div>
                    </>
                  )}
                </>
              ) : (
                <div className={styles.empty}>
                  <History24Regular />
                  <Text size={500} weight="semibold">{zh ? '还没有扫描记录' : 'No scans saved yet'}</Text>
                  {root ? (
                    <>
                      <span className={styles.path}>{root}</span>
                      <Text>{zh ? '记录两次此位置的扫描即可查看变化。' : 'Save two scans of this location to compare changes.'}</Text>
                    </>
                  ) : (
                    <Text>{zh ? '请先在空间分析中输入目录或选择盘符。' : 'Choose a drive or enter a folder in Space Analyzer first.'}</Text>
                  )}
                </div>
              )}
              <Text className={styles.muted}>{retention}</Text>
            </div>
          </DialogContent>
          <DialogActions style={{ gridColumn: '1 / -1', flexWrap: 'wrap', gap: 8 }}>
            <Button onClick={onClose}>{zh ? '关闭' : 'Close'}</Button>
            {data && <Button icon={<ArrowDownload20Regular />} onClick={() => exportReport(data, lang)}>
              {zh ? '导出 Markdown 对比报告' : 'Export Markdown report'}
            </Button>}
            {root && listing.data && <Button appearance="primary" title={root} onClick={() => onCapture(root)}>
              {after ? (zh ? '再次扫描并记录' : 'Scan and save again') : (zh ? '记录首次扫描' : 'Save first scan')}
            </Button>}
          </DialogActions>
        </DialogBody>
        {pending && (
          <Dialog open modalType="alert" onOpenChange={(_, { open }) => { if (!open && !busy) setPending(undefined); }}>
            <DialogSurface>
              <DialogBody>
                <DialogTitle>{zh ? '删除这条扫描记录？' : 'Delete this scan record?'}</DialogTitle>
                <DialogContent>
                  <div className={styles.stack}>
                    <Text className={styles.path}>{pending.root_path}</Text>
                    <Text>{historyTime(pending, lang)} · {formatBytes(pending.total_bytes)}</Text>
                    <Text>{zh
                      ? '仅删除这条本机历史记录，磁盘中的文件和文件夹会保留。记录删除后无法恢复。'
                      : 'Only this local record will be deleted. Your files and folders will stay intact. This cannot be undone.'}</Text>
                    {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
                  </div>
                </DialogContent>
                <DialogActions>
                  <Button disabled={busy} onClick={() => setPending(undefined)}>{zh ? '取消' : 'Cancel'}</Button>
                  <Button disabled={busy} appearance="primary" onClick={() => void remove()}>
                    {zh ? '仅删除记录' : 'Delete record only'}
                  </Button>
                </DialogActions>
              </DialogBody>
            </DialogSurface>
          </Dialog>
        )}
      </DialogSurface>
    </Dialog>
  );
}
