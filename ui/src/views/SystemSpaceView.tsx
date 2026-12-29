import { useMemo, useRef, useState } from 'react';
import { Badge, Button, MessageBar, MessageBarBody, Select, Spinner } from '@fluentui/react-components';
import {
  ArrowClockwiseRegular, ArrowDownloadRegular, ArrowRightRegular, BoxRegular, CodeRegular,
  DesktopRegular, DeveloperBoardRegular, FolderOpenRegular, SearchRegular, ShieldCheckmarkRegular,
} from '@fluentui/react-icons';
import { api, type ComponentAnalysis, type DriverLink, type Lang, type SystemArea, type SystemAreaId, type SystemSpaceReport } from '../api';
import { exclusiveTotal, size } from '../appSpace';
import { cleanupTime } from '../cleanupHistory';
import { areaBreakdown, bySize, categoryLabel, componentMessage, driverLabels, driverRows, isAbsent, zones } from '../systemSpace';
import { ScanStatusBar } from '../ScanStatusBar';
import { useScanJob } from '../useScanJob';
import './systemSpace.css';

type Props = {
  lang: Lang;
  revision: number;
  isAdmin: boolean;
  onOpenRule: (id: string) => void;
  onManage: (id: 'drivers' | 'apps') => void;
};
type Snapshot = { report: SystemSpaceReport; time: string; revision: number };
type DetailsProps = Pick<Props, 'lang' | 'onOpenRule' | 'onManage'> & { area: SystemArea; report: SystemSpaceReport };
const icons = { winsxs: DesktopRegular, installer: BoxRegular, assembly: CodeRegular, drivers: DeveloperBoardRegular, downloads: ArrowDownloadRegular };
const colors = ['#685cdc', '#2883b9', '#168878', '#bd741f', '#bc5f84', '#7c869b'];
const zoneIds = Object.keys(zones) as SystemAreaId[];

function SymbolTile({ id }: { id: SystemAreaId }) {
  const Icon = icons[id];
  return <span aria-hidden className="ss-icon" style={{ color: zones[id].color }}><Icon /></span>;
}

function Summary({ usage, lang }: { usage: SystemSpaceReport['usage']; lang: Lang }) {
  const zh = lang === 'zh';
  return <div className="ss-summary ss-card">
    <div><span>{zh ? '已测总占用' : 'Measured total'}</span><strong>{size(usage.allocated_bytes)}</strong>
      <small>{usage.file_count.toLocaleString()}{zh ? ' 个文件 · 已去重' : ' unique files'}</small></div>
    <div><span>{zh ? '各区独占合计' : 'Exclusive total'}</span><strong>{size(exclusiveTotal(usage))}</strong>
      <small>{zh ? '仅在单一区域内出现' : 'Located within a single area'}</small></div>
    <div><span>{zh ? '共享或归属未定' : 'Shared or uncertain'}</span><strong>{size(usage.shared_bytes)}</strong>
      <small>{zh ? '已去重 ' + usage.hard_link_aliases.toLocaleString() + ' 条硬链接' : usage.hard_link_aliases.toLocaleString() + ' duplicate links excluded'}</small></div>
  </div>;
}

function DismPanel({ info, lang }: { info: ComponentAnalysis; lang: Lang }) {
  const zh = lang === 'zh';
  const rows = [
    [zh ? '实际大小' : 'Actual size', info.actual_size],
    [zh ? '其中与 Windows 共享' : 'Of which shared', info.shared_size],
    [zh ? '备份和已禁用功能' : 'Backups and disabled features', info.backups_size],
    [zh ? '缓存和临时数据' : 'Cache and temporary data', info.cache_size],
    [zh ? '可回收包数' : 'Reclaimable packages', info.reclaimable_packages],
    [zh ? '上次清理' : 'Last cleanup', info.last_cleanup],
  ] as const;
  return <div className="ss-block">
    <h3>{zh ? 'DISM 组件存储分析' : 'DISM component store analysis'}</h3>
    <p className="ss-note">{componentMessage(info, lang)}</p>
    {rows.some(([, v]) => v !== null) && <>
      <dl className="ss-dism">{rows.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value ?? '—'}</dd></div>)}</dl>
      <small>{zh ? 'DISM 的实际大小已包含共享文件。此处使用系统报告的单位，不能与上方文件统计相加。'
        : 'The DISM total includes shared files. Its figures have a different scope. Do not add them to file totals.'}</small>
    </>}
  </div>;
}

function InstallerPanel({ links, lang }: { links: SystemSpaceReport['installer']; lang: Lang }) {
  const zh = lang === 'zh';
  const [all, setAll] = useState(false);
  return <div className="ss-block">
    <div className="ss-line"><h3>{zh ? '关联软件' : 'Linked products'}</h3>
      <span>{zh ? '已关联 ' : 'Linked '}{links.linked_count} / {links.package_count}{zh ? ' 个包' : ' packages'}</span></div>
    {links.partial && <p className="ss-warning">{zh ? '目录或注册信息读取不完整，仅列出已核实的关联。' : 'Incomplete folder or registry data. Showing verified links only.'}</p>}
    {links.conflict_count > 0 && <small>{zh ? '归属冲突，已从列表排除的包数' : 'Conflicting packages excluded'} · {links.conflict_count}</small>}
    {links.products.length > 0 && <>
      <small>{zh ? '顶层 MSI / MSP · 按文件逻辑大小排列，最多展示 30 项' : 'Top-level MSI / MSP files by logical size, up to 30 products'}</small>
      {links.products.slice(0, all ? undefined : 4).map((p) =>
        <div className="ss-record" key={p.name}><span>{p.name}<small>{p.package_count}{zh ? ' 个包' : ' packages'}</small></span><b>{size(p.logical_bytes)}</b></div>)}
      {links.products.length > 4 && <Button size="small" appearance="subtle" onClick={() => setAll(!all)}>
        {all ? (zh ? '收起' : 'Collapse') : (zh ? '展开软件列表' : 'Show more products')}</Button>}
    </>}
    <p className="ss-note">{zh ? '修复、更新或卸载软件时可能需要这些文件。未匹配到软件的包也应保留。'
      : 'Repair, updates and removal can depend on these files. Keep packages even when no owner was identified.'}</p>
  </div>;
}

function DriversPanel({ area, report, lang }: Pick<DetailsProps, 'area' | 'report' | 'lang'>) {
  const zh = lang === 'zh';
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(6);
  const rows = useMemo(() => driverRows(area.locations, report.drivers), [area, report]);
  const filtered = rows.filter((row) => filter === 'all' || row.status === filter);
  return <div className="ss-block">
    <div className="ss-line">
      <h3>{zh ? '驱动包状态' : 'Driver packages'} · {filtered.length}</h3>
      <Select aria-label={zh ? '筛选状态' : 'Filter status'} size="small" value={filter} onChange={(_, d) => { setFilter(d.value); setLimit(6); }}>
        <option value="all">{zh ? '全部状态' : 'All states'}</option>
        {(Object.keys(driverLabels) as DriverLink['status'][]).map((id) =>
          <option key={id} value={id}>{driverLabels[id][lang]} ({rows.filter((r) => r.status === id).length})</option>)}
      </Select>
    </div>
    <small>{zh ? '按包内独占量排列。旧版候选仍需核对设备与依赖，状态未知时请保留。'
      : 'Sorted by exclusive package size. Check devices and dependencies before reviewing older packages. Keep unknown packages.'}</small>
    {filtered.slice(0, limit).map(({ location, folder, record, status }) =>
      <div className="ss-record" key={location.path}>
        <span title={location.path}>{record ? record.original_name + ' · ' + record.published_name : folder}
          {record && <small>{record.provider} · {record.version}</small>}
          {record?.newer_version && <small>{zh ? '较新版本 ' : 'Newer '}{record.newer_version}</small>}
          {location.partial && <small>{zh ? '部分可读' : 'Partial'}</small>}</span>
        <span className="ss-end"><b>{size(location.allocated_bytes)}</b><small>{driverLabels[status][lang]}</small></span>
      </div>)}
    {filtered.length > limit && <Button size="small" appearance="subtle" onClick={() => setLimit(limit + 20)}>{zh ? '显示更多驱动' : 'More drivers'}</Button>}
  </div>;
}

function Locations({ area, lang }: Pick<DetailsProps, 'area' | 'lang'>) {
  const zh = lang === 'zh';
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(8);
  const [open, setOpen] = useState(false);
  const rows = useMemo(() => [...area.locations].sort(bySize), [area]);
  const reveal = async (path: string) => {
    setError('');
    try { await api.revealInExplorer(path); } catch (e) { setError(String(e)); }
  };
  if (!rows.length) return null;
  return <details className="ss-block" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary>{zh ? '文件位置' : 'Locations'} · {rows.length}</summary>
    {open && <div className="ss-fold">
      <small>{zh ? '只计各行独占部分。相同路径的不同分类分别计量。' : 'Per-location exclusive bytes. Categories can share a path.'}</small>
      {error && <div className="ss-warning" role="alert">{error}</div>}
      {rows.slice(0, limit).map((row) => <div className="ss-location" key={row.key + row.path}>
        <span><small>{categoryLabel(row.key, lang, area.id)}{row.partial && (zh ? ' · 部分可读' : ' · Partial')}</small>{row.path}</span>
        <b>{size(row.allocated_bytes)}</b>
        <Button icon={<FolderOpenRegular />} appearance="subtle" size="small" onClick={() => void reveal(row.path)}
          aria-label={(zh ? '在资源管理器中定位 ' : 'Show in File Explorer ') + row.path} />
      </div>)}
      {rows.length > limit && <Button size="small" onClick={() => setLimit(limit + 20)}>{zh ? '更多位置' : 'More locations'}</Button>}
    </div>}
  </details>;
}

export function SystemDetails({ area, report, lang, onOpenRule, onManage }: DetailsProps) {
  const zh = lang === 'zh';
  const id = area.id;
  const zone = zones[id];
  const groups = areaBreakdown(area);
  const absent = isAbsent(area);
  const actions = {
    winsxs: [zh ? '查看组件维护说明' : 'Review maintenance', () => onOpenRule('clean-001')],
    installer: [zh ? '查看安装缓存清单' : 'Installer inventory', () => onOpenRule('clean-016')],
    assembly: [zh ? '查看保护说明' : 'Review protections', () => onOpenRule('clean-026')],
    drivers: [zh ? '打开驱动管理' : 'Manage drivers', () => onManage('drivers')],
    downloads: [zh ? '查看应用安装包' : 'Review downloads', () => onManage('apps')],
  } as const;
  const [action, handle] = actions[id];
  return <section className="ss-card ss-detail" aria-label={zone[lang]}>
    <div className="ss-line">
      <div className="ss-group"><SymbolTile id={id}/><div><h2>{zone[lang]}</h2>
        <small>{zh ? '独占 ' : 'Exclusive '}{size(area.exclusive_bytes)} · {zh ? '共享 ' : 'Shared '}{size(area.shared_bytes)}</small></div></div>
      <div className="ss-end"><strong>{absent ? (zh ? '未找到' : 'Not found') : size(area.allocated_bytes)}</strong>
        <small>{zh ? '关联占用' : 'Related size'}</small></div>
    </div>
    {area.partial && <p className="ss-warning">{zh ? '此区域未能完整测量。仅合计已测文件，横线表示未知。'
      : 'Incomplete measurement. Totals cover measured files. A dash means unknown.'}</p>}
    {groups.some((g) => !!g.allocated_bytes) && <div className="ss-bar" aria-hidden>
      {groups.map((g, i) => !!g.allocated_bytes && <span key={g.key}
        style={{ background: g.key === 'shared' ? '#8993a7' : colors[i % colors.length], flex: g.allocated_bytes }} />)}
    </div>}
    {!!groups.length && <div className="ss-parts">{groups.map((g, i) =>
      <div key={g.key}><i style={{ background: g.key === 'shared' ? '#8993a7' : colors[i % colors.length] }} />
        <span>{categoryLabel(g.key, lang, id)}{g.partial && (zh ? ' · 部分' : ' · Partial')}</span>
        <b>{size(g.allocated_bytes)}</b></div>)}</div>}
    {id === 'winsxs' && <DismPanel info={report.component} lang={lang}/>}
    {id === 'installer' && <InstallerPanel links={report.installer} lang={lang}/>}
    {id === 'drivers' && <DriversPanel area={area} report={report} lang={lang}/>}
    {id === 'assembly' && <p className="ss-note">{zh
      ? '原生映像是已编译的 .NET 程序代码，全局程序集缓存可供多个程序共用。此区域只读，系统会管理这些文件。'
      : 'Native images contain compiled .NET code. The global assembly cache can serve multiple applications. Keep these Windows-managed files.'}</p>}
    {id === 'downloads' && <p className="ss-note">{zh
      ? '只核实 NVIDIA 常用下载目录中的驱动安装包。其他文件可能包含应用更新。请在应用深度清理中核对版本与保留原因。'
      : 'Recognized driver installers in known NVIDIA download folders are listed separately. Other files can include app updates. Review versions in App cleanup.'}</p>}
    <div className="ss-line ss-footer"><small>{zh ? '仅打开对应页面，不会自动执行操作。' : 'Opens a review page without applying changes.'}</small>
      <Button size="small" icon={<ArrowRightRegular />} iconPosition="after" onClick={handle}>{action}</Button></div>
    <Locations area={area} lang={lang}/>
  </section>;
}

export function SystemResults({ report, lang, onManage, onOpenRule }: Omit<DetailsProps, 'area'>) {
  const zh = lang === 'zh';
  const { usage } = report;
  const [selected, setSelected] = useState<SystemAreaId>('winsxs');
  const panel = useRef<HTMLDivElement>(null);
  const active = usage.areas.find((a) => a.id === selected) ?? usage.areas[0];
  const largest = Math.max(1, ...usage.areas.map((a) => a.exclusive_bytes ?? 0));
  if (!active) return <p role="status">{zh ? '暂时无法读取系统目录。' : 'System folders unavailable.'}</p>;
  return <>
    <Summary usage={usage} lang={lang}/>
    {usage.partial && <div role="status" className="ss-warning">{zh ? '部分位置不可读或无法测量，合计仅包含已测文件。'
      : 'Some locations were unavailable. Totals include measured files only.'}</div>}
    <div className="ss-layout" ref={panel}>
      <section className="ss-card ss-areas">
        <div className="ss-line"><h2>{zh ? '系统区域' : 'System areas'}</h2><small>{zh ? '独占空间' : 'Exclusive'}</small></div>
        {usage.areas.map((area) => <button key={area.id} type="button" aria-pressed={active.id === area.id} onClick={() => {
          setSelected(area.id);
          if (panel.current && panel.current.clientWidth < 740) requestAnimationFrame(() =>
            panel.current?.querySelector('.ss-detail')?.scrollIntoView({ block: 'start' }));
        }}>
          <SymbolTile id={area.id}/><span className="ss-item">
            <span className="ss-line"><b>{zones[area.id][lang]}</b>
              <b>{isAbsent(area) ? (zh ? '未找到' : 'Not found') : size(area.exclusive_bytes)}</b></span>
            <small>{zones[area.id].subtitle}{area.partial && (zh ? ' · 部分可读' : ' · Partial')}</small>
            <span className="ss-track"><i style={{ background: zones[area.id].color, width: (area.exclusive_bytes ?? 0) / largest * 100 + '%' }} /></span>
          </span>
        </button>)}
        <small>{zh ? '共享文件在总量中只计一次。系统占用不能直接当作可释放空间。' : 'Shared files count once globally. Sizes do not predict cleanup savings.'}</small>
      </section>
      <SystemDetails key={active.id} area={active} report={report} lang={lang} onOpenRule={onOpenRule} onManage={onManage}/>
    </div>
  </>;
}

export default function SystemSpaceView({ lang, isAdmin, revision, onManage, onOpenRule }: Props) {
  const zh = lang === 'zh';
  const scan = useScanJob();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState('');
  const measure = async () => {
    if (scan.active) return;
    setError('');
    try {
      const report = await scan.run({ kind: 'system_space' });
      if (report) setSnapshot({ report, time: new Date().toISOString(), revision });
    } catch (e) { setError(String(e)); }
  };
  const start = <Button appearance="primary" disabled={!!scan.active} onClick={() => void measure()}
    icon={scan.active ? <Spinner size="tiny"/> : snapshot ? <ArrowClockwiseRegular/> : <SearchRegular/>}>
    {scan.active ? (zh ? '正在分析…' : 'Analyzing…') : snapshot ? (zh ? '重新诊断' : 'Scan again') : (zh ? '开始诊断' : 'Start diagnostics')}
  </Button>;
  return <div className="ss-root">
    {snapshot ? <div className="ss-line">
      <div className="ss-group"><Badge color="brand" appearance="tint">{zh ? '只读' : 'Read only'}</Badge>
        <span>{zh ? '扫描于 ' : 'Scanned '}{cleanupTime(snapshot.time, lang)}</span></div>{start}
    </div> : <section className="ss-card ss-intro">
      <div>
        <div className="ss-group ss-kicker"><ShieldCheckmarkRegular/>{zh ? '本机只读诊断' : 'Read-only local diagnostics'}</div>
        <h2>{zh ? '了解 Windows 文件占用了多少空间' : 'See where Windows uses disk space'}</h2>
        <p>{zh ? '测量五个系统区域，区分独占与共享文件。可核对软件安装缓存、驱动版本和系统维护建议。'
          : 'Measure five areas, separate shared files, and check Installer, driver and maintenance information.'}</p>
        <p>{isAdmin ? (zh ? '本次会调用 DISM 分析组件存储，不会执行清理。' : 'Includes a read-only DISM component query.')
          : (zh ? '标准权限即可开始。DISM 维护建议仅在管理员窗口提供。' : 'Start with standard access. DISM advice requires an administrator window.')}</p>
        {start}
      </div>
      <div className="ss-list">{zoneIds.map((id) => <div className="ss-group" key={id}>
        <SymbolTile id={id}/><b>{zones[id][lang]}</b><small>{zones[id].subtitle}</small>
      </div>)}</div>
    </section>}
    {(scan.active || scan.cancelled) && <ScanStatusBar lang={lang} store={scan.statusStore} cancel={scan.cancel} cancelled={scan.cancelled}/>}
    {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
    {snapshot && revision !== snapshot.revision && <p className="ss-warning">{zh ? '维护或清理操作可能改变了占用，请重新诊断。'
      : 'Maintenance or cleanup may have changed storage. Scan again to refresh.'}</p>}
    {snapshot && <SystemResults report={snapshot.report} lang={lang} onManage={onManage} onOpenRule={onOpenRule}/>}
  </div>;
}
