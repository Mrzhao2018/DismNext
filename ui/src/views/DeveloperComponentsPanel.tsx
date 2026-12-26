import { useDeferredValue, useMemo, useState } from 'react';
import {
  Badge, Button, Input, MessageBar, MessageBarBody, Spinner, Text,
  makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular, ArrowRight16Regular, ChevronDown16Regular,
  ChevronRight16Regular, Code20Regular, Search20Regular,
} from '@fluentui/react-icons';
import { formatBytes, type DeveloperComponent, type DeveloperComponentReport, type Lang } from '../api';
import {
  componentAdvice, componentOverview, componentTarget, componentTitle, familyNames,
  filterComponents, type ComponentFamily, type ComponentTarget,
} from '../developerComponents';
import { ScanStatusBar } from '../ScanStatusBar';
import { useScanJob } from '../useScanJob';

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', gap: '12px', minHeight: 0, height: '100%',
    overflowY: 'auto', padding: '2px', fontVariantNumeric: 'tabular-nums',
  },
  heading: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
    gap: '8px 20px', padding: '12px 16px', borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  title: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 360px', minWidth: 0 },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px' },
  muted: { color: tokens.colorNeutralForeground3 },
  families: {
    display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: '8px',
    '@media (max-width: 1040px)': { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
    '@media (max-width: 710px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  },
  family: {
    display: 'flex', flexDirection: 'column', gap: '6px', textAlign: 'left', font: 'inherit',
    padding: '10px 12px', backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusLarge, border: '1px solid ' + tokens.colorNeutralStroke2,
    cursor: 'pointer', color: tokens.colorNeutralForeground1,
    ':hover': { backgroundColor: tokens.colorNeutralBackground1Hover },
    ':disabled': { cursor: 'default', color: tokens.colorNeutralForeground3, backgroundColor: tokens.colorNeutralBackground2 },
  },
  selected: {
    border: '1px solid ' + tokens.colorBrandStroke1, backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1,
  },
  track: {
    height: '4px', borderRadius: '3px', overflow: 'hidden', marginTop: 'auto',
    backgroundColor: tokens.colorNeutralBackground4,
  },
  controls: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px' },
  rows: {
    display: 'flex', flexDirection: 'column', gap: '6px', overflowY: 'auto', flex: 1,
    minHeight: '200px', padding: '8px', borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  entry: {
    backgroundColor: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusMedium,
    border: '1px solid ' + tokens.colorNeutralStroke2, overflowWrap: 'anywhere',
  },
  row: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(120px, auto)',
    alignItems: 'center', gap: '8px', padding: '8px 12px',
    '@media (max-width: 820px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
  },
  expand: {
    display: 'grid', gridTemplateColumns: '16px minmax(0, 1fr) auto', alignItems: 'center', gap: '10px',
    cursor: 'pointer', padding: '4px', textAlign: 'left', color: 'inherit',
    font: 'inherit', backgroundColor: 'transparent', border: 'none',
    ':hover': { color: tokens.colorBrandForeground1 },
  },
  amount: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' },
  action: { display: 'flex', justifyContent: 'flex-end' },
  details: {
    display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 16px 14px 42px',
    borderTop: '1px solid ' + tokens.colorNeutralStroke2,
  },
  path: { fontFamily: 'Consolas, monospace', color: tokens.colorNeutralForeground2, userSelect: 'text' },
  empty: { padding: '18px 12px', textAlign: 'center', color: tokens.colorNeutralForeground3 },
});

interface Props {
  lang: Lang;
  onLocate: (target: ComponentTarget) => void;
}

function ComponentRow({ item, lang, versions, onLocate }: Props & { item: DeveloperComponent; versions: number }) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const [expanded, setExpanded] = useState(false);
  const target = componentTarget(item, lang);
  const title = componentTitle(item, lang);
  const newer = item.newer_version;
  return (
    <div className={styles.entry} role="listitem">
      <div className={styles.row}>
        <button className={styles.expand} type="button" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
          <span>
            <Text block weight="semibold">{title}</Text>
            <span className={styles.line}>
              {versions > 1 && item.paths.length > 0 && <Text size={200} className={styles.muted}>
                {zh ? `${versions} 个版本并存` : `${versions} versions installed`}
              </Text>}
              {newer && <Text size={200} style={{ color: tokens.colorBrandForeground1 }}>
                {item.arch
                  ? (zh ? `同架构另有较高版本 ${newer}` : `Newer version for this architecture · ${newer}`)
                  : (zh ? `另有较高版本 ${newer}` : `Newer version installed · ${newer}`)}
              </Text>}
              {item.partial && <Badge appearance="tint" size="small" color="warning">{zh ? '部分统计' : 'Partial'}</Badge>}
            </span>
          </span>
          <span className={styles.amount}>
            <Text weight="semibold">{item.allocated_bytes === null ? '—' : formatBytes(item.allocated_bytes)}</Text>
            <Text size={200} className={styles.muted}>
              {item.allocated_bytes === null ? (zh ? '占用未知' : 'Unmeasured')
                : (zh ? `${item.file_count.toLocaleString()} 个文件` : `${item.file_count.toLocaleString()} files`)}
            </Text>
          </span>
        </button>
        <div className={styles.action}>
          {item.managed_by_vs ? (
            <Badge appearance="tint" color="informative">Visual Studio Installer</Badge>
          ) : target ? (
            <Button size="small" icon={<ArrowRight16Regular />} iconPosition="after"
              onClick={() => onLocate(target)}>
              {zh ? '定位卸载项' : 'Find in desktop apps'}{target.ids.size > 1 && ` (${target.ids.size})`}
            </Button>
          ) : (
            <Text size={200} className={styles.muted}>{zh ? '无对应卸载项' : 'No linked entry'}</Text>
          )}
        </div>
      </div>
      {expanded && (
        <div className={styles.details}>
          <Text>{componentAdvice(item, lang)}</Text>
          <Text size={200} weight="semibold">{zh ? '安装路径' : 'Install paths'}</Text>
          {item.paths.length ? item.paths.map((path) => (
            <Text key={path} size={200} className={styles.path}>{path}</Text>
          )) : <Text size={200} className={styles.muted}>{zh ? '未找到可统计的目录。' : 'No measurable folder found.'}</Text>}
          {target && <>
            <Text size={200} weight="semibold">{zh ? '对应的桌面软件' : 'Linked desktop apps'}</Text>
            {item.apps.map((app) => <Text key={app.id} size={200}>{app.display_name}</Text>)}
          </>}
        </div>
      )}
    </div>
  );
}

export function ComponentResults({ report, lang, onLocate }: Props & { report: DeveloperComponentReport }) {
  const zh = lang === 'zh';
  const styles = useStyles();
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query);
  const [family, setFamily] = useState<ComponentFamily | null>(null);
  const { families, versions } = useMemo(() => componentOverview(report.items), [report.items]);
  const filtered = useMemo(() => filterComponents(report.items, family, search), [report.items, family, search]);
  const total = report.allocated_bytes;
  const incomplete = report.partial || report.items.some((item) => item.partial || item.accounted_bytes === null);

  return (
    <>
      {incomplete && <MessageBar intent="warning">
        <MessageBarBody>{zh
          ? '部分目录无法统计或不支持 NTFS 分配量查询。合计仅包含已测数据，横线表示未知。'
          : 'Some folders could not be measured or do not support NTFS allocation queries. Totals include measured files only. A dash indicates unknown usage.'}
        </MessageBarBody>
      </MessageBar>}
      {report.items.length > 0 ? <>
        <div className={styles.families} role="group" aria-label={zh ? '按组件家族筛选' : 'Filter by family'}>
          {families.map(({ family: key, count, bytes, partial }) => (
            <button key={key} type="button" disabled={!count} aria-pressed={family === key}
              className={mergeClasses(styles.family, family === key && styles.selected)}
              onClick={() => setFamily(family === key ? null : key)}>
              <Text weight="semibold">{familyNames[key][lang]}</Text>
              <span className={styles.line}>
                <Text weight="bold" size={400}>{bytes === null ? '—' : formatBytes(bytes)}</Text>
                <Text size={200} className={styles.muted}>{zh ? `${count} 项` : `${count} items`}</Text>
                {partial && bytes !== null && <Text size={200}>{zh ? '部分' : 'Partial'}</Text>}
              </span>
              <span className={styles.track} aria-hidden="true">
                {total !== null && total > 0 && bytes !== null &&
                  <span style={{ display: 'block', height: '100%', backgroundColor: tokens.colorBrandBackground,
                    width: `${Math.min(bytes / total * 100, 100)}%` }} />}
              </span>
            </button>
          ))}
        </div>
        <div className={styles.controls}>
          <div className={styles.line}>
            <Text weight="semibold">
              {family ? familyNames[family][lang] : (zh ? '全部组件' : 'All components')} · {filtered.length}
            </Text>
            <Text size={200} className={styles.muted}>{zh ? '展开查看路径与管理建议' : 'Expand for paths and guidance'}</Text>
            {(family || query) && (
              <Button size="small" appearance="subtle" onClick={() => { setQuery(''); setFamily(null); }}>
                {zh ? '清除筛选' : 'Clear filters'}
              </Button>
            )}
          </div>
          <Input size="small" contentBefore={<Search20Regular />} value={query}
            aria-label={zh ? '搜索开发组件' : 'Search developer components'}
            placeholder={zh ? '名称、版本、架构或路径' : 'Name, version, arch or path'}
            style={{ width: 250, maxWidth: '100%' }} onChange={(_, data) => setQuery(data.value)} />
        </div>
        <div role="list" aria-label={zh ? '开发组件' : 'Developer components'} className={styles.rows}>
          {filtered.map((item) => (
            <ComponentRow key={JSON.stringify([item.kind, item.version, item.arch, item.paths[0], item.apps[0]?.id])}
              item={item} lang={lang} versions={versions.get(item.kind)?.size ?? 0} onLocate={onLocate} />
          ))}
          {!filtered.length && <Text className={styles.empty}>{zh ? '未找到匹配的组件。' : 'No matching components.'}</Text>}
        </div>
      </> : <Text className={styles.empty}>
        {zh ? '本次扫描未发现支持的开发组件。' : 'No supported developer components were found.'}
      </Text>}
    </>
  );
}

export function DeveloperComponentsPanel({ lang, onLocate, blocked, stale }: Props & {
  blocked: boolean;
  stale: boolean;
}) {
  const zh = lang === 'zh';
  const styles = useStyles();
  const scan = useScanJob();
  const [report, setReport] = useState<DeveloperComponentReport>();
  const [error, setError] = useState<string>();
  const run = async () => {
    if (scan.active || blocked) return;
    setReport(undefined);
    setError(undefined);
    try {
      const result = await scan.run({ kind: 'developer_components' });
      if (result) setReport(result);
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <div className={styles.root}>
      <div className={styles.heading}>
        <div className={styles.title}>
          <div className={styles.line}>
            <Code20Regular style={{ color: tokens.colorBrandForeground1 }} />
            {report ? <>
              <Text weight="semibold">{zh ? 'NTFS 实际占用' : 'NTFS allocation'}</Text>
              <Text weight="bold" size={500}>{report.allocated_bytes === null ? '—' : formatBytes(report.allocated_bytes)}</Text>
              <Text size={200} className={styles.muted}>
                {zh ? `${report.file_count.toLocaleString()} 个文件 · 已去重 ${report.hard_link_aliases.toLocaleString()} 个硬链接`
                  : `${report.file_count.toLocaleString()} files · ${report.hard_link_aliases.toLocaleString()} hard-link aliases excluded`}
              </Text>
            </> : (
              <Text size={400} weight="semibold">{zh ? '查看开发组件占用与并存版本' : 'Review disk usage and side-by-side versions'}</Text>
            )}
          </div>
          {!report && <Text>Windows SDK · Python · .NET SDK / {zh ? '运行时' : 'runtimes'} · CUDA / cuDNN</Text>}
          <Text size={200} className={styles.muted}>
            {zh
              ? '只读扫描。项目依赖和卸载可释放的空间未知。'
              : 'Read-only scan. Dependencies and reclaimable space are unknown.'}
            {report && (zh ? '每项单独统计，汇总时共享文件只计一次。' : ' Each row is measured separately. Totals count shared files once.')}
            {zh ? '定位卸载项仅筛选桌面软件列表。' : ' Finding an entry only filters the desktop app list.'}
          </Text>
        </div>
        <Button appearance="primary" disabled={!!scan.active || blocked} onClick={() => void run()}
          icon={scan.active ? <Spinner size="tiny" /> : <ArrowClockwise20Regular />}>
          {scan.active ? (zh ? '正在扫描…' : 'Scanning…')
            : report ? (zh ? '重新扫描' : 'Scan again') : (zh ? '扫描开发组件' : 'Scan components')}
        </Button>
      </div>
      <ScanStatusBar store={scan.statusStore} cancel={scan.cancel} cancelled={scan.cancelled} lang={lang} />
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {blocked && <Text role="status">{zh ? '请先在“桌面软件卸载”中核对当前卸载状态。' : 'Check the uninstall status in Desktop Software before scanning.'}</Text>}
      {stale && !blocked && !report && !scan.active && <Text role="status">
        {zh ? '此前的组件清单已失效，请重新扫描。' : 'The previous inventory is out of date. Scan developer components again.'}
      </Text>}
      {report && <ComponentResults report={report} lang={lang} onLocate={onLocate} />}
    </div>
  );
}
