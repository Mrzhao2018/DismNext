import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge, Button, MessageBar, MessageBarBody, Spinner, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  Apps20Regular, ArrowClockwise20Regular, ChevronDown16Regular, ChevronRight16Regular,
  DocumentTable20Regular, LockClosed16Regular, Scan20Regular,
} from '@fluentui/react-icons';
import {
  formatBytes, type AppxPackageInfo, type Lang, type WindowsAppsGroup, type WindowsAppsReport,
  type WindowsAppsVersion,
} from '../api';
import { ScanStatusBar } from '../ScanStatusBar';
import { useScanJob } from '../useScanJob';
import { managementTarget, matchesGroup, protectionReason, rankGroups, type WindowsAppsFilter } from '../windowsApps';
import { readPackageHints } from '../windowsAppsCsv';
import { InventoryHeader, InventorySearch, useInventoryStyles } from './AppInventory';
import { VirtualList } from './VirtualList';

const useStyles = makeStyles({
  metrics: {
    display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px',
  },
  metric: {
    display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px 14px',
    backgroundColor: tokens.colorNeutralBackground2, borderRadius: tokens.borderRadiusMedium,
    '@media (max-width: 840px)': { padding: '9px' },
  },
  filter: {
    minWidth: 0, fontSize: tokens.fontSizeBase200,
    '&[aria-pressed="true"]': { backgroundColor: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1 },
  },
  filters: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' },
  expand: {
    width: '100%', display: 'grid', alignItems: 'center', gap: '12px', textAlign: 'left',
    gridTemplateColumns: '16px minmax(0, 1fr) minmax(90px, auto)', padding: '11px 10px',
    border: 'none', borderRadius: tokens.borderRadiusMedium, backgroundColor: 'transparent',
    cursor: 'pointer', font: 'inherit', color: 'inherit',
    ':hover': { color: tokens.colorBrandForeground1 },
  },
  identity: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' },
  amount: { display: 'flex', flexDirection: 'column', gap: '6px', textAlign: 'right' },
  version: {
    padding: '14px 14px 14px 38px', display: 'flex', flexDirection: 'column',
    gap: '7px', overflowWrap: 'anywhere', backgroundColor: tokens.colorNeutralBackground2,
    borderTop: '1px solid ' + tokens.colorNeutralStroke2,
    '@media (max-width: 840px)': { padding: '12px' },
  },
  lock: { display: 'flex', alignItems: 'center', gap: '6px', color: tokens.colorNeutralForeground2 },
  dependent: { paddingBlock: '3px', userSelect: 'text', overflowWrap: 'anywhere', fontSize: tokens.fontSizeBase200 },
  summary: { cursor: 'pointer', color: tokens.colorBrandForeground1, width: 'fit-content' },
});

const size = (bytes: number | null) => bytes === null ? '—' : formatBytes(bytes);
const share = (value: number | null, total: number | null) =>
  total && value ? Math.min(100, 100 * value / total) + '%' : '0%';

interface Actions {
  lang: Lang;
  packages: AppxPackageInfo[];
  blocked: boolean;
  onReview: (version: WindowsAppsVersion) => void;
}

export function VersionDetails({ version: v, lang, packages, blocked, onReview }: Actions & {
  version: WindowsAppsVersion;
}) {
  const styles = useStyles();
  const common = useInventoryStyles();
  const zh = lang === 'zh';
  const target = managementTarget(v, packages);
  const reason = protectionReason(v, lang);
  const status = (value: boolean | null) => value === null ? (zh ? '未知' : 'Unknown')
    : value ? (zh ? '是' : 'Yes') : (zh ? '否' : 'No');
  return (
    <div className={styles.version}>
      <div className={common.controls}>
        <div className={common.line}>
          <Text weight="semibold">{v.version} · {v.arch}</Text>
          {v.current_user && <Badge color="brand" appearance="tint">{zh ? '当前用户已注册' : 'Registered for you'}</Badge>}
          {v.current_user !== true && <Text size={200} className={common.muted}>
            {zh ? '当前用户注册' : 'Registered for you'} · {status(v.current_user)}
          </Text>}
          {v.partial && <Badge color="warning" appearance="tint">{zh ? '部分实测' : 'Partial'}</Badge>}
        </div>
        {target ? (
          <Button disabled={blocked} onClick={() => onReview(v)}>
            {zh ? '核对卸载' : 'Review removal'}
          </Button>
        ) : (
          <span className={styles.lock}>
            <LockClosed16Regular />
            <Text>{reason ?? (zh ? '未匹配可管理的完整包名' : 'No exact manageable package match')}</Text>
          </span>
        )}
      </div>
      <div className={common.line}>
        <Text weight="semibold">{zh ? '版本占用' : 'Version size'} {size(v.allocated_bytes)}</Text>
        <Text>{zh ? '独占' : 'Exclusive'} {size(v.exclusive_bytes)}</Text>
        <Text size={200} className={common.muted}>
          {zh ? '其他用户注册' : 'Registered for others'} · {status(v.other_users)}
          {'　'}{zh ? '已暂存' : 'Staged'} · {status(v.staged)}
        </Text>
      </div>
      {v.dependents.length > 0 && <details>
        <summary className={styles.summary}>
          {zh ? '依赖此版本的应用包' : 'Required by'} · {v.dependents.length}
        </summary>
        {v.dependents.map((name) => <div key={name} className={styles.dependent}>{name}</div>)}
      </details>}
      <Text size={200} className={common.path}>
        {v.install_location || v.package_full_name}
      </Text>
      {!v.install_location && <Text size={200} className={common.muted}>
        {zh ? '未能核实安装路径。' : 'Install path unavailable.'}
      </Text>}
    </div>
  );
}

const filters = {
  all: { zh: '全部', en: 'All' },
  multiple: { zh: '多版本', en: 'Multiple versions' },
  protected: { zh: '含受保护包', en: 'Protected' },
  partial: { zh: '测量不完整', en: 'Incomplete' },
};
const categories = {
  install_bytes: { zh: '应用本体', en: 'Installed files' },
  user_data_bytes: { zh: '用户数据', en: 'User data' },
  update_bytes: { zh: '更新包', en: 'Update packages' },
};
const metrics = Object.keys(categories) as (keyof typeof categories)[];
const groupKey = (g: WindowsAppsGroup) => g.family_name;

type SearchProps = { searchRequest?: { query?: string } | null };

function Results({ report, hints, searchRequest, ...actions }: Actions & SearchProps & { report: WindowsAppsReport; hints: number }) {
  const { lang } = actions;
  const zh = lang === 'zh';
  const styles = useStyles();
  const common = useInventoryStyles();
  const [query, setQuery] = useState(searchRequest?.query ?? '');
  const search = useDeferredValue(query);
  const [filter, setFilter] = useState<WindowsAppsFilter>('all');
  const [expanded, setExpanded] = useState<string>();
  useEffect(() => {
    if (!searchRequest) return;
    setQuery(searchRequest.query ?? '');
    setFilter('all');
    setExpanded(undefined);
  }, [searchRequest]);
  const groups = useMemo(() => rankGroups(report.groups, filter, search), [report, filter, search]);
  const counts = useMemo(() => (Object.keys(filters) as WindowsAppsFilter[]).map((id) => ({
    id, count: report.groups.filter((group) => matchesGroup(group, id)).length,
  })), [report]);
  const limits = [
    !report.directory_listed && (zh ? '未能列出全部 WindowsApps 目录' : 'WindowsApps listing incomplete'),
    !report.current_user_checked && (zh ? '当前用户注册状态未核实' : 'Current user not verified'),
    !report.all_users_checked && (zh ? '部分注册和暂存状态未知' : 'Other users and staging may be unknown'),
    report.partial && (zh ? '仅汇总已测数据' : 'Measured files only'),
  ].filter(Boolean);
  return (
    <>
      {limits.length > 0 && <MessageBar intent={!report.current_user_checked ? 'warning' : 'info'}>
        <MessageBarBody>{limits.join(zh ? '，' : '. ')}{zh ? '。' : '.'}
          {!report.directory_listed && !hints && (zh ? ' 可用 CSV 补充包名。' : ' Use a CSV to suggest more package names.')}
        </MessageBarBody>
      </MessageBar>}
      {hints > 0 && <Text role="status">
        {zh ? `CSV 包名匹配 ${report.hints_matched} / ${hints}，占用以本机实测为准。`
          : `Matched ${report.hints_matched} of ${hints} CSV hints. Sizes were measured locally.`}
      </Text>}
      <div className={styles.metrics}>
        {metrics.map((key) => (
          <div key={key} className={styles.metric}>
            <div className={common.controls}>
              <Text>{categories[key][lang]}</Text>
              <Text weight="semibold" size={400}>{size(report[key])}</Text>
            </div>
            <div className={common.track} style={{ marginTop: 'auto' }} aria-hidden="true">
              <span className={common.bar} style={{ width: share(report[key], report.allocated_bytes) }} />
            </div>
          </div>
        ))}
      </div>
      <div className={common.controls}>
        <div className={styles.filters} role="group" aria-label={zh ? '筛选应用组' : 'Filter app groups'}>
          {counts.map(({ id, count }) => (
            <Button key={id} aria-pressed={filter === id} className={styles.filter}
              appearance="subtle" onClick={() => setFilter(id)}>
              {filters[id][lang]} {count}
            </Button>
          ))}
        </div>
        <InventorySearch lang={lang} value={query} onChange={setQuery}
          label={zh ? '搜索 WindowsApps' : 'Search WindowsApps'}
          placeholder={zh ? '包名、版本、架构或路径' : 'Package, version, architecture or path'} />
      </div>
      <div className={common.list}>
        {!groups.length ? <div className={common.empty}>
          {!report.groups.length ? (zh ? '本次扫描未发现应用包。' : 'No packages found during this scan.')
            : (zh ? '未找到匹配的应用组。' : 'No matching app groups.')}
          {report.groups.length > 0 && <Button onClick={() => { setFilter('all'); setQuery(''); }}>
            {zh ? '清除搜索与筛选' : 'Reset search and filters'}
          </Button>}
        </div> : (
          <VirtualList key={filter + ':' + search} rows={groups} getKey={groupKey} estimate={70} gap={0}
            label={zh ? '按实测占用降序排列的应用组' : 'App groups by measured usage'} renderRow={(group) => {
              const open = expanded === group.family_name;
              return (
                <div className={common.row}>
                  <button className={styles.expand} type="button" aria-expanded={open}
                    onClick={() => setExpanded(open ? undefined : group.family_name)}>
                    {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                    <span className={styles.identity}>
                      <span className={common.line}>
                        <Text weight="semibold">{group.name}</Text>
                        {group.multi_version && <Badge appearance="tint" color="brand">{filters.multiple[lang]}</Badge>}
                        <Text size={200} className={common.muted}>
                          {zh ? `${group.versions.length} 个包` : `${group.versions.length} packages`}
                        </Text>
                        {group.partial && <Text size={200}>{zh ? '部分实测' : 'Partial'}</Text>}
                      </span>
                      <Text size={200} className={common.muted}>
                        {metrics.map((key) => categories[key][lang] + ' ' + size(group[key])).join('  ·  ')}
                      </Text>
                    </span>
                    <span className={styles.amount}>
                      <Text weight="semibold">{size(group.allocated_bytes)}</Text>
                      <span className={common.track}>
                        <span className={common.bar} style={{ width: share(group.allocated_bytes, groups[0].allocated_bytes) }} />
                      </span>
                    </span>
                  </button>
                  {open && <>
                    {group.versions.map((v) => <VersionDetails key={v.package_full_name} version={v} {...actions} />)}
                    {!group.versions.length && <Text block className={common.details}>{zh ? '无可核对版本' : 'No verified versions'}</Text>}
                  </>}
                </div>
              );
            }} />
        )}
      </div>
    </>
  );
}

export function WindowsAppsPanel({ stale, searchRequest, ...actions }: Actions & SearchProps & { stale: boolean }) {
  const { lang, blocked } = actions;
  const zh = lang === 'zh';
  const common = useInventoryStyles();
  const scan = useScanJob();
  const fileInput = useRef<HTMLInputElement>(null);
  const reader = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false);
  const [hints, setHints] = useState(0);
  const [report, setReport] = useState<WindowsAppsReport>();
  const [error, setError] = useState<string>();
  const busy = reading || !!scan.active;
  useEffect(() => () => reader.current?.abort(), []);

  async function run(file?: File) {
    if (busy || blocked || reader.current) return;
    setError(undefined);
    let names: string[] | undefined;
    if (file) {
      const controller = new AbortController();
      reader.current = controller;
      setReading(true);
      try {
        names = await readPackageHints(file, controller.signal);
        if (controller.signal.aborted) return;
        if (!names.length) {
          setError(zh ? 'CSV 中没有可匹配的 WindowsApps 包名。' : 'No WindowsApps package names found in the CSV.');
          return;
        }
      } catch (e) {
        if (!controller.signal.aborted && !(e instanceof Error && e.name === 'AbortError')) {
          setError(zh ? '请检查文件是否可读取，并使用 WinDirStat 导出的 UTF-8 CSV。'
            : 'Check that the file is readable and use a UTF-8 CSV exported by WinDirStat.');
        }
        return;
      } finally {
        reader.current = null;
        setReading(false);
      }
    }
    setReport(undefined);
    setHints(names?.length ?? 0);
    try {
      const result = await scan.run({ kind: 'windows_apps', package_hints: names });
      if (result) setReport(result);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className={common.root}>
      <InventoryHeader lang={lang} report={report} icon={<Apps20Regular />}
        title={zh ? '查看商店应用占用与并存版本' : 'Compare Store app versions and usage'}
        introduction={zh
          ? '只读扫描应用本体、用户数据和更新包，查看各版本的独占空间和依赖关系。也可选择 WinDirStat CSV，仅在本机提取包名并补充扫描。'
          : 'Measure installed files, user data and updates. Compare versions and dependencies in a read-only scan. Optional WinDirStat CSV files are read locally for package names only.'}
        guidance={zh ? '按实测占用排序，横线表示未知。各版本单独统计，独占大小不代表可释放空间。'
          : 'Sorted by usage. A dash means unknown. Exclusive size does not predict space freed.'}
        status={<>
          {!report && searchRequest?.query && <Text role="status">
            {zh ? '扫描后将筛选 ' : 'After scanning, filter by '}{searchRequest.query}
          </Text>}
          {reading ? <div className={common.line}>
            <Spinner size="tiny" /><Text role="status">{zh ? '正在读取 CSV 包名…' : 'Reading CSV hints…'}</Text>
            <Button size="small" onClick={() => reader.current?.abort()}>{zh ? '取消读取' : 'Cancel import'}</Button>
          </div> : (scan.active || scan.cancelled) &&
            <ScanStatusBar store={scan.statusStore} cancel={scan.cancel} cancelled={scan.cancelled} lang={lang} />}
          {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
          {blocked && <Text role="status">{zh ? '请等待应用列表更新或卸载操作结束。' : 'Wait for the app list or uninstall operation to finish.'}</Text>}
          {stale && !blocked && !report && !busy && <Text role="status">
            {zh ? '应用清单已失效，请重新扫描。' : 'App inventory is out of date. Scan again.'}
          </Text>}
        </>}>
        <input type="file" hidden accept=".csv,text/csv" ref={fileInput}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void run(file);
          }} />
        <Button appearance="primary" size={report ? 'medium' : 'large'} disabled={busy || blocked} onClick={() => void run()}
          icon={scan.active ? <Spinner size="tiny" /> : report ? <ArrowClockwise20Regular /> : <Scan20Regular />}>
          {scan.active ? (zh ? '正在扫描…' : 'Scanning…') : report ? (zh ? '重新扫描' : 'Scan again')
            : (zh ? '扫描 WindowsApps' : 'Scan WindowsApps')}
        </Button>
        <Button size={report ? 'medium' : 'large'} icon={<DocumentTable20Regular />} disabled={busy || blocked}
          onClick={() => fileInput.current?.click()}>
          {zh ? '从 CSV 补充扫描' : 'Scan with CSV'}
        </Button>
      </InventoryHeader>
      {report && <Results {...actions} searchRequest={searchRequest} blocked={blocked || busy} report={report} hints={hints} />}
    </div>
  );
}
