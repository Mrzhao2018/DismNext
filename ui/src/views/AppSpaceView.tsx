import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, Input, MessageBar, MessageBarBody, Select, Spinner } from '@fluentui/react-components';
import {
  AppsRegular, ArrowClockwiseRegular, ArrowRightRegular, ChevronRightRegular, DataBarHorizontalRegular,
  FolderOpenRegular, HistoryRegular, SearchRegular, ShieldCheckmarkRegular,
} from '@fluentui/react-icons';
import { api, pickText, type AppSpaceApp, type AppSpaceReport, type CleanupHistory, type CleanupRuleEntry,
  type Lang, type SpaceCategory } from '../api';
import { appActivity, appTypes, categoryBytes, categoryNames, exclusiveTotal, rankApps, relatedRules, size,
  spaceBreakdown, spaceLabel } from '../appSpace';
import { cleanupDelta, cleanupTime, summarizeCleanupHistory } from '../cleanupHistory';
import { usePackageImport } from '../usePackageImport';
import { ScanStatusBar } from '../ScanStatusBar';
import { useScanJob } from '../useScanJob';
import { CleanupHistoryDialog } from './CleanupHistoryDialog';
import './appSpace.css';

type Props = {
  lang: Lang;
  visible: boolean;
  revision: number;
  rules: CleanupRuleEntry[] | null;
  onOpenRule: (id: string) => void;
  onManage: (mode: 'windows_apps' | 'win32', query: string) => void;
};
type Sort = 'exclusive' | 'cache' | 'name';
type Snapshot = { data: AppSpaceReport; time: string; revision: number; fromCsv: boolean };

function AppMark({ id }: { id: string }) {
  const brand = appTypes[id];
  return <span aria-hidden="true" className="as-mark" style={{ background: brand?.color }}>{brand?.mark ?? <AppsRegular />}</span>;
}

function Introduction({ lang, children }: { lang: Lang; children: ReactNode }) {
  const zh = lang === 'zh';
  return <section className="as-intro as-surface">
    <div>
      <span className="as-minor"><ShieldCheckmarkRegular />{zh ? '本机只读扫描 · 8 组应用' : 'Read-only local scan · 8 app groups'}</span>
      <h2>{zh ? '把分散在各处的文件，按应用汇总' : 'See each app’s files in one place'}</h2>
      <p>{zh ? '查看程序、用户数据和缓存各占多少空间，按实际占用排序。只扫描已知目录，不读取对话内容。'
        : 'Measure known installation, user data and cache folders. The scan checks file metadata without reading conversations.'}</p>
      {children}
    </div>
    <div className="as-supported">
      {Object.entries(appTypes).map(([id, type]) => <div key={id}><AppMark id={id} />{type[lang]}</div>)}
    </div>
  </section>;
}

function Overview({ data, lang }: { data: AppSpaceReport; lang: Lang }) {
  const zh = lang === 'zh';
  return <section className="as-summary as-surface">
    <div><span>{zh ? '已测总占用' : 'Measured total'}</span><strong>{size(data.allocated_bytes)}</strong>
      <small>{zh ? data.apps.length + ' 组应用 · ' + data.file_count.toLocaleString() + ' 个文件'
        : data.apps.length + ' app groups · ' + data.file_count.toLocaleString() + ' files'}</small></div>
    <div><span>{zh ? '应用独占' : 'Exclusive to one app'}</span><strong>{size(exclusiveTotal(data))}</strong>
      <small>{zh ? '归属明确的文件占用' : 'Files attributed to a single app'}</small></div>
    <div><span>{zh ? '共享或归属未定' : 'Shared or uncertain'}</span><strong>{size(data.shared_bytes)}</strong>
      <small>{zh ? '已去重 ' + data.hard_link_aliases.toLocaleString() + ' 条硬链接'
        : data.hard_link_aliases.toLocaleString() + ' duplicate links excluded'}</small></div>
  </section>;
}

export function AppSpaceDetails({ app, history, lang, rules, onManage, onOpenRule, onHistory }:
  Pick<Props, 'rules' | 'lang' | 'onManage' | 'onOpenRule'> & {
    app: AppSpaceApp; history: CleanupHistory | null | undefined; onHistory: () => void;
  }) {
  const zh = lang === 'zh';
  const [category, setCategory] = useState<SpaceCategory | null>(null);
  const [failure, setFailure] = useState('');
  const breakdown = spaceBreakdown(app);
  const label = spaceLabel(app, lang);
  const ruleIds = relatedRules(app);
  const previews = ruleIds.flatMap((id) => {
    const entry = rules?.find(({ rule }) => rule.id === id);
    return entry && entry.rule.source !== 'custom' ? [entry.rule] : [];
  });
  const activity = useMemo(() => history && appActivity(app, summarizeCleanupHistory(history, 30)), [app, history]);
  const locations = app.locations.filter((loc) => !category || loc.category === category)
    .sort((a, b) => (b.allocated_bytes ?? -1) - (a.allocated_bytes ?? -1));
  const hasPackage = app.id === 'codex' || app.locations.some((loc) => /\\WindowsApps\\|\\Packages\\/i.test(loc.path));
  const manageQuery = appTypes[app.id]?.query ?? app.name;
  const reveal = async (path: string) => {
    setFailure('');
    try { await api.revealInExplorer(path); } catch (e) { setFailure(String(e)); }
  };

  return <section className="as-details as-surface" aria-label={label}>
    <div className="as-line">
      <div className="as-heading"><AppMark id={app.id} /><div><h2>{label}</h2>
        <small>{zh ? '独占 ' : 'Exclusive '}{size(app.exclusive_bytes)} · {zh ? '关联共享 ' : 'Shared '}{size(app.shared_bytes)}</small>
      </div></div>
      <div className="as-total">{size(app.allocated_bytes)}<small>{zh ? '关联占用' : 'Related size'}</small></div>
    </div>
    {app.partial && <div className="as-warning">{zh ? '部分位置无法完整测量。此处仅列出已测数据，横线表示未知。'
      : 'Some locations were not fully measured. A dash indicates unknown size.'}</div>}
    <div className="as-stack" aria-hidden>
      {breakdown.map(({ kind, bytes, color }) => !!bytes &&
        <span key={kind} style={{ background: color, flex: bytes, opacity: !category || category === kind ? 1 : .26 }} />)}
    </div>
    <div className="as-legend">
      {breakdown.map(({ kind, bytes, color, ...names }) => {
        const text = <><i style={{ background: color }}/><span>{names[lang]}</span><strong>{size(bytes)}</strong></>;
        return kind === 'shared' || kind === 'cross' ? <div key={kind}>{text}</div>
          : <button key={kind} type="button" aria-pressed={kind === category} onClick={() => setCategory(kind === category ? null : kind)}>{text}</button>;
      })}
    </div>
    {!!app.cross_category_bytes && <small>{zh ? '应用内跨分类的硬链接只计一次，已包含在该应用的独占量中，不重复分配到各目录。'
      : 'Links across categories in one app count once in its exclusive size, separately from location totals.'}</small>}
    <small>{zh ? '点击分类筛选下方位置。共享项只计入总量一次，占用大小不能用于估算可释放空间。'
      : 'Choose a category to filter locations. Shared files count once in the total. Size does not predict space reclaimed.'}</small>

    <div className="as-block">
      <div className="as-line"><h3>{zh ? '关联操作' : 'Related actions'}</h3>
        <div className="as-actions">
          {hasPackage && <Button size="small" onClick={() => onManage('windows_apps', label)}>{zh ? '多版本管理' : 'Store versions'}</Button>}
          <Button size="small" icon={<ArrowRightRegular />} iconPosition="after"
            onClick={() => onManage('win32', manageQuery)}>{zh ? '卸载管理' : 'Manage installs'}</Button>
        </div>
      </div>
      {previews.length > 0 ? <>
        {previews.map((rule) => <button className="as-rule" key={rule.id} type="button" onClick={() => onOpenRule(rule.id)}>
          <span>{pickText(rule.name, lang)}</span><b>{zh ? '预览规则' : 'Preview'}<ChevronRightRegular /></b>
        </button>)}
        <small>{zh ? '只打开规则预览，保留原有勾选。部分规则会同时检查其他应用。'
          : 'Opens a preview without changing your selection. Some rules also match other apps.'}</small>
      </> : <small>{zh ? '当前没有适用的缓存清理规则，可查看下方位置。' : 'No applicable cache rules. See locations below.'}</small>}
    </div>

    <div className="as-block">
      <div className="as-line">
        <h3>{zh ? '关联规则 · 近 30 天' : 'Related rules · Last 30 days'}</h3>
        <Button size="small" icon={<HistoryRegular />} appearance="subtle" onClick={onHistory}>{zh ? '全部历史' : 'All history'}</Button>
      </div>
      {activity && activity.count ? <p>{zh ? '参与清理 ' + activity.count + ' 次，最近一次在 ' : activity.count + ' runs, last on '}
        {cleanupTime(activity.latest!, lang)}</p>
        : <small>{history === undefined ? (zh ? '读取中…' : 'Loading…') : !history ? (zh ? '暂时无法读取历史' : 'History unavailable')
          : (zh ? '最近没有相关清理记录' : 'No related cleanups recently')}</small>}
      {history && !history.enabled && <small>{zh ? '历史记录已暂停' : 'History recording paused'}</small>}
      {activity && activity.growth.map((g) => <div className="as-line" key={g.id + String(g.is_admin)}>
        <span>{pickText(g.name, lang)}{g.is_admin && (zh ? ' · 管理员' : ' · Admin')}</span>
        <strong>{zh ? '再增长 ' : 'Regrowth '}{cleanupDelta(g.delta)}</strong>
      </div>)}
      {!!activity?.growth.length && <small>{zh ? '按对应规则的匹配文件大小计算，可能含其他应用及未到清理期限的文件。'
        : 'Includes all files matching each rule, even in other apps or below the age limit.'}</small>}
    </div>

    <div className="as-block">
      <div className="as-line"><h3>{category ? categoryNames[category][lang] : (zh ? '文件位置' : 'Locations')} · {locations.length}</h3>
        {category && <Button size="small" appearance="subtle" onClick={() => setCategory(null)}>{zh ? '显示全部' : 'Show all'}</Button>}
      </div>
      <small>{zh ? '每行只计该位置的独占量，已单列的子目录与共享文件不重复计入。'
        : 'Each location excludes shared files and subfolders listed separately.'}</small>
      {failure && <div role="alert" className="as-warning">{failure}</div>}
      {locations.map((row) => <div className="as-location" key={row.path + row.category}>
        <div><small>{categoryNames[row.category][lang]}{row.partial && (zh ? ' · 部分可读' : ' · Partial')}</small>
          <div>{row.path}</div></div>
        <strong>{size(row.allocated_bytes)}</strong>
        <Button size="small" appearance="subtle" icon={<FolderOpenRegular />}
          aria-label={(zh ? '在资源管理器中定位 ' : 'Show in File Explorer ') + row.path}
          title={zh ? '在资源管理器中定位' : 'Show in File Explorer'} onClick={() => void reveal(row.path)} />
      </div>)}
    </div>
  </section>;
}

export default function AppSpaceView({ lang, visible, revision, rules, onManage, onOpenRule }: Props) {
  const zh = lang === 'zh';
  const scan = useScanJob();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('exclusive');
  const [selected, setSelected] = useState('');
  const [history, setHistory] = useState<CleanupHistory | null>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const layout = useRef<HTMLDivElement>(null);
  const data = snapshot?.data;
  const list = useMemo(() => data ? rankApps(data.apps, search, sort, lang) : [], [data, search, sort, lang]);
  const active = list.find((a) => a.id === selected) ?? list[0];
  const score = (app: AppSpaceApp) => sort === 'cache' ? categoryBytes(app, 'cache') : app.exclusive_bytes;
  const largest = Math.max(1, ...list.map((app) => score(app) ?? 0));

  useEffect(() => {
    if (!visible || !data || historyOpen) return;
    let live = true;
    api.getCleanupHistory().then((value) => { if (live) setHistory(value); }, () => { if (live) setHistory(null); });
    return () => { live = false; };
  }, [data, visible, historyOpen, revision]);

  const csv = usePackageImport(lang);
  const measure = async (file?: File) => {
    if (scan.active || csv.reading) return;
    setError('');
    try {
      const names = file ? await csv.read(file) : undefined;
      if (file && !names) return;
      const result = await scan.run({ kind: 'app_space', package_hints: names });
      if (result) {
        setSnapshot({ data: result, time: new Date().toISOString(), revision, fromCsv: !!file });
        setSearch('');
      }
    } catch (e) { setError(String(e)); }
  };

  const scanButton = <div className="as-actions">
    <Button appearance="primary" disabled={!!scan.active || csv.reading} onClick={() => void measure()}
    icon={scan.active ? <Spinner size="tiny" /> : data ? <ArrowClockwiseRegular /> : <SearchRegular />}>
    {scan.active ? (zh ? '正在扫描…' : 'Scanning…') : data ? (zh ? '重新扫描' : 'Rescan') : (zh ? '扫描应用占用' : 'Scan app storage')}
    </Button>
    <input hidden accept=".csv,text/csv" type="file" ref={csv.fileInput} onChange={(event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void measure(file);
    }} />
    {csv.reading ? <Button icon={<Spinner size="tiny" />} onClick={csv.abort}>{zh ? '取消读取' : 'Cancel reading'}</Button>
      : <Button disabled={!!scan.active} onClick={() => csv.fileInput.current?.click()}
        title={zh ? '仅在本机提取 WinDirStat CSV 中的 WindowsApps 包名，再核对当前安装目录。' : 'Read WindowsApps names locally from WinDirStat CSV and check current folders.'}>
        {zh ? '从 CSV 补充扫描' : 'Scan with CSV'}
      </Button>}
  </div>;

  return <div className="as-root">
    {snapshot ? <div className="as-line as-tools">
      <div className="as-heading"><Badge appearance="tint" color="brand">{zh ? '只读' : 'Read only'}</Badge>
        <span>{(zh ? '扫描于 ' : 'Scanned ') + cleanupTime(snapshot.time, lang)}
          {snapshot.fromCsv && (zh ? ' · 已使用 CSV 包名' : ' · CSV hints used')}</span></div>
      {scanButton}
    </div> : <Introduction lang={lang}>{scanButton}</Introduction>}
    {(scan.active || scan.cancelled) && <ScanStatusBar store={scan.statusStore} cancel={scan.cancel} cancelled={scan.cancelled} lang={lang} />}
    {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
    {snapshot && revision !== snapshot.revision && <MessageBar intent="warning"><MessageBarBody>
      {zh ? '清理或应用管理操作后，原有数据可能已改变。请重新扫描。' : 'Storage may have changed since the last scan. Scan again to refresh.'}
    </MessageBarBody></MessageBar>}
    {data && <>
      <Overview data={data} lang={lang} />
      {data.partial && <div className="as-warning" role="status">
        {zh ? '部分目录不可读或无法测量。总量仅包含已测文件，可用 WinDirStat CSV 补充 WindowsApps 包名，再核对本机目录。'
          : 'Some folders could not be measured. Totals cover measured files only. Use WinDirStat CSV to recheck known WindowsApps folders.'}
      </div>}
      {!data.apps.length ? <p className="as-surface as-blank">{zh ? '未在已知位置找到应用。可在空间分析中查看自定义安装目录。'
        : 'No known app folders found. Use Disk analysis to check custom locations.'}</p>
        : <div className="as-layout" ref={layout}>
          <section className="as-surface as-rank">
            <div className="as-line"><h2><DataBarHorizontalRegular />{zh ? '占用排行' : 'App ranking'}</h2>
              <Select aria-label={zh ? '排序方式' : 'Sort by'} size="small" value={sort} onChange={(_, d) => setSort(d.value as Sort)}>
                <option value="exclusive">{zh ? '独占优先' : 'Exclusive'}</option>
                <option value="cache">{zh ? '缓存优先' : 'Cache'}</option>
                <option value="name">{zh ? '按名称' : 'Name'}</option>
              </Select>
            </div>
            <Input placeholder={zh ? '搜索应用' : 'Search apps'} aria-label={zh ? '搜索应用' : 'Search apps'} contentBefore={<SearchRegular />}
              value={search} onChange={(_, d) => setSearch(d.value)} />
            <small>{sort === 'cache' ? (zh ? '按缓存占用显示，含未到清理期限的文件' : 'All cache files, including newer ones')
              : (zh ? '按独占量显示，不重复计算共享文件' : 'Exclusive size, excluding shared files')}</small>
            {!list.length && <Button appearance="subtle" onClick={() => setSearch('')}>{zh ? '没有匹配应用，清除搜索' : 'No results. Clear search'}</Button>}
            {list.map((app) => <button type="button" className="as-rankrow" key={app.id} aria-pressed={active?.id === app.id}
              onClick={() => {
                setSelected(app.id);
                const panel = layout.current;
                if (panel && panel.clientWidth <= 730) requestAnimationFrame(() =>
                  panel.querySelector('.as-details')?.scrollIntoView({ block: 'start' }));
              }}>
              <AppMark id={app.id} /><div><div className="as-line"><b>{spaceLabel(app, lang)}</b><strong>{size(score(app))}</strong></div>
                <div className="as-meter"><i style={{ width: (score(app) ?? 0) / largest * 100 + '%' }} /></div>
              </div>
            </button>)}
          </section>
          {active && <AppSpaceDetails key={active.id + snapshot?.time} app={active} history={history} lang={lang} rules={rules}
            onManage={onManage} onOpenRule={onOpenRule} onHistory={() => setHistoryOpen(true)} />}
        </div>}
    </>}
    <CleanupHistoryDialog open={visible && historyOpen} lang={lang} onClose={() => setHistoryOpen(false)} onChange={setHistory} />
  </div>;
}
