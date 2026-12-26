import { useDeferredValue, useMemo, useState } from 'react';
import {
  Badge, Button, MessageBar, MessageBarBody, Spinner, Text,
  makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular, ArrowRight16Regular, ChevronDown16Regular,
  ChevronRight16Regular, Code24Regular, Scan20Regular,
} from '@fluentui/react-icons';
import { formatBytes, type DeveloperComponent, type DeveloperComponentReport, type Lang } from '../api';
import {
  componentAdvice, componentOverview, componentTarget, componentTitle, familyNames,
  filterComponents, type ComponentFamily, type ComponentTarget,
} from '../developerComponents';
import { InventoryHeader, InventorySearch, useInventoryStyles } from './AppInventory';
import { ScanStatusBar } from '../ScanStatusBar';
import { useScanJob } from '../useScanJob';

const useStyles = makeStyles({
  families: {
    display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: '8px',
    '@media (max-width: 1080px)': { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
    '@media (max-width: 710px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  },
  family: {
    display: 'flex', flexDirection: 'column', gap: '8px', textAlign: 'left', font: 'inherit',
    padding: '12px', backgroundColor: tokens.colorNeutralBackground2, minWidth: 0,
    borderRadius: tokens.borderRadiusMedium, border: '1px solid transparent',
    cursor: 'pointer', color: tokens.colorNeutralForeground1,
    ':hover': { backgroundColor: tokens.colorNeutralBackground1Hover },
    ':disabled': { cursor: 'default', color: tokens.colorNeutralForeground3 },
  },
  selected: {
    border: '1px solid ' + tokens.colorBrandStroke1, backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1,
  },
  row: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 176px',
    alignItems: 'center', gap: '6px 14px', padding: '6px',
    '@media (max-width: 820px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
  },
  expand: {
    display: 'grid', gridTemplateColumns: '16px minmax(0, 1fr) auto', alignItems: 'center', gap: '10px',
    cursor: 'pointer', padding: '6px 4px', textAlign: 'left', color: 'inherit',
    font: 'inherit', backgroundColor: 'transparent', border: 'none', borderRadius: tokens.borderRadiusMedium,
    ':hover': { color: tokens.colorBrandForeground1 },
  },
  amount: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '3px' },
  action: { display: 'flex', justifyContent: 'flex-end' },
  item: { display: 'flex', flexDirection: 'column', gap: '3px' },
  paths: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(350px, 100%), 1fr))', gap: '12px' },
  advice: { color: tokens.colorBrandForeground1, marginBottom: '4px' },
});

interface Props {
  lang: Lang;
  onLocate: (target: ComponentTarget) => void;
}

function ComponentRow({ item, lang, versions, onLocate }: Props & { item: DeveloperComponent; versions: number }) {
  const styles = useStyles();
  const common = useInventoryStyles();
  const zh = lang === 'zh';
  const [expanded, setExpanded] = useState(false);
  const target = componentTarget(item, lang);
  const title = componentTitle(item, lang);
  const newer = item.newer_version;
  return (
    <div className={common.row} role="listitem">
      <div className={styles.row}>
        <button className={styles.expand} type="button" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
          <span className={styles.item}>
            <Text block weight="semibold">{title}</Text>
            <span className={common.line}>
              {versions > 1 && item.paths.length > 0 && <Text size={200} className={common.muted}>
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
            <Text size={200} className={common.muted}>
              {item.allocated_bytes === null ? (zh ? '占用未知' : 'Unmeasured')
                : (zh ? `${item.file_count.toLocaleString()} 个文件` : `${item.file_count.toLocaleString()} files`)}
            </Text>
          </span>
        </button>
        <div className={styles.action}>
          {item.managed_by_vs ? (
            <Badge appearance="tint" color="informative">Visual Studio Installer</Badge>
          ) : target ? (
            <Button appearance="subtle" style={{ color: tokens.colorBrandForeground1 }} icon={<ArrowRight16Regular />} iconPosition="after"
              onClick={() => onLocate(target)}>
              {zh ? '定位卸载项' : 'Find in apps'}{target.ids.size > 1 && ` (${target.ids.size})`}
            </Button>
          ) : (
            <Text size={200} className={common.muted}>{zh ? '无对应卸载项' : 'No linked entry'}</Text>
          )}
        </div>
      </div>
      {expanded && (
        <div className={common.details}>
          <Text className={styles.advice}>{componentAdvice(item, lang)}</Text>
          <div className={styles.paths}>
            <div className={styles.item}>
              <Text weight="semibold">{zh ? '安装路径' : 'Install paths'}</Text>
              {item.paths.length ? item.paths.map((path) => (
                <span key={path} className={common.path}>{path}</span>
              )) : <span className={common.muted}>{zh ? '未找到可统计的目录。' : 'No measurable folder found.'}</span>}
            </div>
            {target && (
              <div className={styles.item}>
                <Text weight="semibold">{zh ? '对应的桌面软件' : 'Linked desktop apps'}</Text>
                {item.apps.map((app) => <Text key={app.id}>{app.display_name}</Text>)}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function ComponentResults({ report, lang, onLocate }: Props & { report: DeveloperComponentReport }) {
  const zh = lang === 'zh';
  const styles = useStyles();
  const common = useInventoryStyles();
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
          ? '部分目录无法测量。合计仅包含已测数据，横线表示未知。'
          : 'Only measured files are included. A dash means the size is unknown.'}
        </MessageBarBody>
      </MessageBar>}
      {report.items.length > 0 ? <>
        <div className={styles.families} role="group" aria-label={zh ? '按组件家族筛选' : 'Filter by family'}>
          {families.map(({ family: key, count, bytes, partial }) => (
            <button key={key} type="button" disabled={!count} aria-pressed={family === key}
              className={mergeClasses(styles.family, family === key && styles.selected)}
              onClick={() => setFamily(family === key ? null : key)}>
              <span className={common.controls}>
                <Text weight="semibold">{familyNames[key][lang]}</Text>
                <span className={common.muted}>{zh ? count + ' 项' : count + ' items'}</span>
              </span>
              <span className={common.line}>
                <Text weight="bold" size={400}>{bytes === null ? '—' : formatBytes(bytes)}</Text>
                {partial && bytes !== null && <Text size={200}>{zh ? '部分' : 'Partial'}</Text>}
              </span>
              <span className={common.track} aria-hidden="true" style={{ marginTop: 'auto' }}>
                {total !== null && total > 0 && bytes !== null &&
                  <span className={common.bar} style={{
                    width: `${Math.min(bytes / total * 100, 100)}%` }} />}
              </span>
            </button>
          ))}
        </div>
        <div className={common.controls}>
          <div className={common.line}>
            <Text weight="semibold">
              {family ? familyNames[family][lang] : (zh ? '全部组件' : 'All components')} · {filtered.length}
            </Text>
            <Text size={200} className={common.muted}>{zh ? '展开查看路径与管理建议' : 'Expand for paths and guidance'}</Text>
            {(family || query) && (
              <Button size="small" appearance="subtle" onClick={() => { setQuery(''); setFamily(null); }}>
                {zh ? '清除筛选' : 'Clear filters'}
              </Button>
            )}
          </div>
          <InventorySearch lang={lang} value={query} onChange={setQuery}
            label={zh ? '搜索开发组件' : 'Search developer components'}
            placeholder={zh ? '名称、版本、架构或路径' : 'Name, version, architecture or path'} />
        </div>
        <div role="list" aria-label={zh ? '开发组件' : 'Developer components'} className={common.list}>
          {filtered.map((item) => (
            <ComponentRow key={JSON.stringify([item.kind, item.version, item.arch, item.paths[0], item.apps[0]?.id])}
              item={item} lang={lang} versions={versions.get(item.kind)?.size ?? 0} onLocate={onLocate} />
          ))}
          {!filtered.length && <Text className={common.empty}>{zh ? '未找到匹配的组件。' : 'No matching components.'}</Text>}
        </div>
      </> : <Text className={common.empty}>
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
  const common = useInventoryStyles();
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
    <div className={common.root}>
      <InventoryHeader lang={lang} report={report} icon={<Code24Regular />}
        title={zh ? '查看开发组件占用与并存版本' : 'Compare versions of developer tools'}
        introduction={zh
          ? '只读扫描 Windows SDK、Python、.NET 和 CUDA / cuDNN，按版本比较磁盘占用。定位卸载项仅筛选桌面软件，不会启动卸载。'
          : 'Compare Windows SDK, Python, .NET and CUDA / cuDNN versions in a read-only scan. Finding an entry only filters your desktop apps.'}
        guidance={zh
          ? '共享文件在合计中只计一次。卸载前请核对项目依赖，实际释放空间未知。'
          : 'Totals count shared files once. Check project dependencies before removal. Space freed may vary.'}
        status={<>
          <ScanStatusBar store={scan.statusStore} cancel={scan.cancel} cancelled={scan.cancelled} lang={lang} />
          {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
          {blocked && <Text role="status">{zh ? '请先在“桌面软件”中核对当前卸载状态。' : 'Check the uninstall status in Desktop apps before scanning.'}</Text>}
          {stale && !blocked && !report && !scan.active && <Text role="status">
            {zh ? '此前的组件清单已失效，请重新扫描。' : 'The previous inventory is out of date. Scan developer components again.'}
          </Text>}
        </>}>
        <Button appearance="primary" size={report ? 'medium' : 'large'} disabled={!!scan.active || blocked}
          onClick={() => void run()}
          icon={scan.active ? <Spinner size="tiny" /> : report ? <ArrowClockwise20Regular /> : <Scan20Regular />}>
          {scan.active ? (zh ? '正在扫描…' : 'Scanning…')
            : report ? (zh ? '重新扫描' : 'Scan again') : (zh ? '扫描开发组件' : 'Scan components')}
        </Button>
      </InventoryHeader>
      {report && <ComponentResults report={report} lang={lang} onLocate={onLocate} />}
    </div>
  );
}
