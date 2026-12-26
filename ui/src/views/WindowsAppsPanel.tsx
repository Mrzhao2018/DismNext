import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge, Button, Input, MessageBar, MessageBarBody, Spinner, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  Apps20Regular, ArrowClockwise20Regular, ChevronDown16Regular, ChevronRight16Regular,
  LockClosed16Regular, Search20Regular,
} from '@fluentui/react-icons';
import {
  formatBytes, type AppxPackageInfo, type Lang, type WindowsAppsGroup, type WindowsAppsReport,
  type WindowsAppsVersion,
} from '../api';
import { ScanStatusBar } from '../ScanStatusBar';
import { useScanJob } from '../useScanJob';
import { managementTarget, matchesGroup, protectionReason, rankGroups, type WindowsAppsFilter } from '../windowsApps';
import { readPackageHints } from '../windowsAppsCsv';
import { VirtualList } from './VirtualList';

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: '10px',
    overflowY: 'auto', padding: '2px', fontVariantNumeric: 'tabular-nums',
  },
  header: {
    display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'center',
    gap: '8px 16px', backgroundColor: tokens.colorNeutralBackground2, padding: '12px 16px',
    borderRadius: tokens.borderRadiusLarge,
  },
  heading: { display: 'flex', flexDirection: 'column', flex: '1 1 360px', minWidth: 0, gap: '4px' },
  line: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  metrics: {
    display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px',
  },
  metric: {
    display: 'flex', flexDirection: 'column', gap: '6px', padding: '8px 12px',
    border: '1px solid ' + tokens.colorNeutralStroke2, borderRadius: tokens.borderRadiusLarge,
  },
  track: {
    height: '4px', borderRadius: '2px', overflow: 'hidden', backgroundColor: tokens.colorNeutralBackground4,
  },
  bar: { display: 'block', height: '100%', backgroundColor: tokens.colorBrandBackground },
  controls: {
    display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'space-between', alignItems: 'center',
  },
  list: {
    display: 'flex', flexDirection: 'column', padding: '8px', minHeight: '200px', flex: 1,
    backgroundColor: tokens.colorNeutralBackground2, borderRadius: tokens.borderRadiusLarge,
  },
  group: {
    borderRadius: tokens.borderRadiusMedium, border: '1px solid ' + tokens.colorNeutralStroke2,
    backgroundColor: tokens.colorNeutralBackground1, overflowWrap: 'anywhere',
  },
  expand: {
    width: '100%', display: 'grid', alignItems: 'center', gap: '10px', textAlign: 'left',
    gridTemplateColumns: '16px minmax(0, 1fr) auto', padding: '10px 12px',
    border: 'none', borderRadius: tokens.borderRadiusMedium, backgroundColor: 'transparent',
    cursor: 'pointer', font: 'inherit', color: 'inherit',
    ':hover': { backgroundColor: tokens.colorNeutralBackground1Hover, color: tokens.colorBrandForeground1 },
  },
  identity: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: '3px' },
  amount: { display: 'flex', flexDirection: 'column', gap: '5px', width: '90px', textAlign: 'right' },
  details: {
    borderTop: '1px solid ' + tokens.colorNeutralStroke2, padding: '10px 14px 10px 38px',
    display: 'flex', flexDirection: 'column', gap: '5px',
  },
  path: {
    color: tokens.colorNeutralForeground2, fontFamily: 'Consolas, monospace', userSelect: 'text',
  },
  empty: { padding: '14px', color: tokens.colorNeutralForeground3 },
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
  const zh = lang === 'zh';
  const target = managementTarget(v, packages);
  const reason = protectionReason(v, lang);
  const status = (value: boolean | null) => value === null ? (zh ? '未知' : 'Unknown')
    : value ? (zh ? '是' : 'Yes') : (zh ? '否' : 'No');
  return (
    <div className={styles.details}>
      <div className={styles.controls}>
        <div className={styles.line}>
          <Text weight="semibold">{v.version} · {v.arch}</Text>
          {v.current_user && <Badge color="brand" appearance="tint">{zh ? '当前用户已注册' : 'Registered for you'}</Badge>}
          {v.current_user !== true && <Text size={200} className={styles.muted}>
            {zh ? '当前用户注册' : 'Registered for you'} · {status(v.current_user)}
          </Text>}
          {v.partial && <Badge color="warning" appearance="tint">{zh ? '部分实测' : 'Partial'}</Badge>}
        </div>
        {target ? (
          <Button size="small" disabled={blocked} onClick={() => onReview(v)}>
            {zh ? '核对卸载' : 'Review removal'}
          </Button>
        ) : (
          <span className={styles.line}>
            <LockClosed16Regular />
            <Text size={200}>{reason ?? (zh ? '未匹配可管理的完整包名' : 'No exact manageable package match')}</Text>
          </span>
        )}
      </div>
      <div className={styles.line}>
        <Text size={200}>{zh ? '版本占用' : 'Version size'} {size(v.allocated_bytes)}</Text>
        <Text size={200}>{zh ? '独占' : 'Exclusive'} {size(v.exclusive_bytes)}</Text>
        <Text size={200} className={styles.muted}>
          {zh ? '其他用户注册' : 'Registered for others'} · {status(v.other_users)}
          {'　'}{zh ? '已暂存' : 'Staged'} · {status(v.staged)}
        </Text>
      </div>
      {v.dependents.length > 0 && <Text size={200}>
        {zh ? '依赖此版本的包' : 'Required by'} · {v.dependents.join(zh ? '、' : ', ')}
      </Text>}
      <Text size={200} className={styles.path}>
        {v.install_location || v.package_full_name}
      </Text>
      {!v.install_location && <Text size={200} className={styles.muted}>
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

function Results({ report, hints, ...actions }: Actions & { report: WindowsAppsReport; hints: number }) {
  const { lang } = actions;
  const zh = lang === 'zh';
  const styles = useStyles();
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query);
  const [filter, setFilter] = useState<WindowsAppsFilter>('all');
  const [expanded, setExpanded] = useState<string>();
  const groups = useMemo(() => rankGroups(report.groups, filter, search), [report, filter, search]);
  const limits = [
    !report.directory_listed && (zh ? '无法完整枚举 WindowsApps 目录' : 'WindowsApps listing incomplete'),
    !report.current_user_checked && (zh ? '当前用户注册状态未核实' : 'Current user not verified'),
    !report.all_users_checked && (zh ? '其他用户和暂存状态可能未知' : 'Other users and staging may be unknown'),
    report.partial && (zh ? '仅汇总已测数据' : 'Measured files only'),
  ].filter(Boolean);
  return (
    <>
      {limits.length > 0 && <MessageBar intent="warning">
        <MessageBarBody>{limits.join(zh ? '，' : '. ')}{zh ? '。' : '.'}
          {!report.directory_listed && !hints && (zh ? ' 可用 CSV 补充包名。' : ' Use a CSV to suggest more package names.')}
        </MessageBarBody>
      </MessageBar>}
      {hints > 0 && <Text size={200} role="status">
        {zh ? `CSV 包名匹配 ${report.hints_matched} / ${hints}，占用以本机实测为准。`
          : `Matched ${report.hints_matched} of ${hints} CSV hints. Sizes were measured locally.`}
      </Text>}
      <div className={styles.metrics}>
        {metrics.map((key) => (
          <div key={key} className={styles.metric}>
            <div className={styles.controls}>
              <Text>{categories[key][lang]}</Text>
              <Text weight="semibold" size={400}>{size(report[key])}</Text>
            </div>
            <div className={styles.track}><span className={styles.bar} style={{ width: share(report[key], report.allocated_bytes) }} /></div>
          </div>
        ))}
      </div>
      <div className={styles.controls}>
        <div className={styles.line} role="group" aria-label={zh ? '筛选应用组' : 'Filter app groups'}>
          {(Object.keys(filters) as WindowsAppsFilter[]).map((id) => (
            <Button size="small" key={id} aria-pressed={filter === id}
              appearance={filter === id ? 'primary' : 'subtle'} onClick={() => setFilter(id)}>
              {filters[id][lang]} {report.groups.filter((group) => matchesGroup(group, id)).length}
            </Button>
          ))}
        </div>
        <Input size="small" contentBefore={<Search20Regular />} value={query}
          aria-label={zh ? '搜索 WindowsApps' : 'Search WindowsApps'}
          placeholder={zh ? '包名、版本、架构或路径' : 'Package, version, arch or path'}
          style={{ width: 250 }} onChange={(_, data) => setQuery(data.value)} />
      </div>
      <div className={styles.list}>
        {!groups.length ? <Text className={styles.empty}>
          {!report.groups.length ? (zh ? '本次扫描未发现应用包。' : 'No packages found during this scan.')
            : (zh ? '未找到匹配的应用组。' : 'No matching app groups.')}
        </Text> : (
          <VirtualList key={filter + ':' + search} rows={groups} getKey={groupKey} estimate={64}
            label={zh ? '按实测占用降序排列的应用组' : 'App groups by measured usage'} renderRow={(group) => {
              const open = expanded === group.family_name;
              return (
                <div className={styles.group}>
                  <button className={styles.expand} type="button" aria-expanded={open}
                    onClick={() => setExpanded(open ? undefined : group.family_name)}>
                    {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                    <span className={styles.identity}>
                      <span className={styles.line}>
                        <Text weight="semibold">{group.name}</Text>
                        {group.multi_version && <Badge appearance="tint" color="brand">{filters.multiple[lang]}</Badge>}
                        <Text size={200} className={styles.muted}>
                          {zh ? `${group.versions.length} 个包` : `${group.versions.length} packages`}
                        </Text>
                        {group.partial && <Text size={200}>{zh ? '部分实测' : 'Partial'}</Text>}
                      </span>
                      <Text size={200} className={styles.muted}>
                        {metrics.map((key) => categories[key][lang] + ' ' + size(group[key])).join('  ·  ')}
                      </Text>
                    </span>
                    <span className={styles.amount}>
                      <Text weight="semibold">{size(group.allocated_bytes)}</Text>
                      <span className={styles.track}>
                        <span className={styles.bar} style={{ width: share(group.allocated_bytes, groups[0].allocated_bytes) }} />
                      </span>
                    </span>
                  </button>
                  {open && <>
                    {group.versions.map((v) => <VersionDetails key={v.package_full_name} version={v} {...actions} />)}
                    {!group.versions.length && <Text block className={styles.details}>{zh ? '无可核对版本' : 'No verified versions'}</Text>}
                  </>}
                </div>
              );
            }} />
        )}
      </div>
    </>
  );
}

export function WindowsAppsPanel({ stale, ...actions }: Actions & { stale: boolean }) {
  const { lang, blocked } = actions;
  const zh = lang === 'zh';
  const styles = useStyles();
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
    <div className={styles.root}>
      <div className={styles.header}>
        <div className={styles.heading}>
          <div className={styles.line}>
            <Apps20Regular style={{ color: tokens.colorBrandForeground1 }} />
            {report ? <>
              <Text weight="semibold">{zh ? 'NTFS 实测合计' : 'NTFS allocation'}</Text>
              <Text size={500} weight="bold">{size(report.allocated_bytes)}</Text>
              <Text size={200} className={styles.muted}>
                {zh ? `${report.file_count.toLocaleString()} 个文件 · 已去重 ${report.hard_link_aliases.toLocaleString()} 个硬链接`
                  : `${report.file_count.toLocaleString()} files · ${report.hard_link_aliases.toLocaleString()} hard-link aliases excluded`}
              </Text>
            </> : <Text size={400} weight="semibold">
              {zh ? '查看商店应用占用与并存版本' : 'Compare Store app versions and disk usage'}
            </Text>}
          </div>
          <Text size={200} className={styles.muted}>
            {report ? (zh ? '按实测合计降序，横线表示未知。各版本单独统计，独占大小不代表可释放空间。'
              : 'Sorted by measured size. A dash means unknown. Exclusive size does not predict space freed.')
              : (zh ? '只读扫描应用本体、用户数据和更新包。可在本地读取 WinDirStat CSV，仅用包名补充扫描。'
                : 'Read-only scan of apps, user data and updates. An optional WinDirStat CSV is read locally for package names only.')}
          </Text>
        </div>
        <div className={styles.line}>
          <input type="file" hidden accept=".csv,text/csv" ref={fileInput}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void run(file);
            }} />
          <Button disabled={busy || blocked} onClick={() => fileInput.current?.click()}>
            {zh ? '从 CSV 补充扫描' : 'Scan with CSV'}
          </Button>
          <Button appearance="primary" disabled={busy || blocked} onClick={() => void run()}
            icon={scan.active ? <Spinner size="tiny" /> : <ArrowClockwise20Regular />}>
            {scan.active ? (zh ? '正在扫描…' : 'Scanning…') : report ? (zh ? '重新扫描' : 'Scan again')
              : (zh ? '扫描 WindowsApps' : 'Scan WindowsApps')}
          </Button>
        </div>
      </div>
      {reading ? <div className={styles.line}>
        <Spinner size="tiny" /><Text role="status">{zh ? '正在读取 CSV 包名…' : 'Reading CSV hints…'}</Text>
        <Button size="small" onClick={() => reader.current?.abort()}>{zh ? '取消读取' : 'Cancel import'}</Button>
      </div> : (scan.active || scan.cancelled) &&
        <ScanStatusBar store={scan.statusStore} cancel={scan.cancel} cancelled={scan.cancelled} lang={lang} />}
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {blocked && <Text role="status">{zh ? '请等待应用列表更新或卸载操作结束。' : 'Wait for the app list or uninstall operation to finish.'}</Text>}
      {stale && !blocked && !report && !busy && <Text role="status">
        {zh ? '应用清单已失效，请重新扫描。' : 'App inventory is out of date. Scan again.'}
      </Text>}
      {report && <Results {...actions} blocked={blocked || busy} report={report} hints={hints} />}
    </div>
  );
}
