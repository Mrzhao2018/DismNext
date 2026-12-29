import { useState } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface,
  DialogTitle, Text, makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import { Info16Regular } from '@fluentui/react-icons';
import { formatBytes, type DiskAnalysisReport, type Lang } from '../api';

interface Props {
  report: DiskAnalysisReport;
  allocated: boolean;
  stale: boolean;
  busy: boolean;
  lang: Lang;
  onChange: (allocated: boolean) => void;
  onMeasure: () => void;
}

const useStyles = makeStyles({
  bar: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', flexShrink: 0, gap: '6px 14px',
    color: tokens.colorNeutralForeground2, padding: '0 4px',
  },
  group: {
    display: 'flex', alignItems: 'stretch', flexWrap: 'wrap', gap: '2px', padding: '3px',
    borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralBackground1, boxShadow: tokens.shadow2,
  },
  option: {
    display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px',
    borderRadius: tokens.borderRadiusMedium, padding: '6px 10px', border: '1px solid transparent',
    color: 'inherit', font: 'inherit', cursor: 'pointer', backgroundColor: 'transparent',
    ':hover:enabled': { backgroundColor: tokens.colorNeutralBackground1Hover },
    ':focus-visible': { outline: '2px solid ' + tokens.colorBrandStroke1, outlineOffset: '1px' },
    ':disabled': { cursor: 'default' },
  },
  chosen: {
    border: '1px solid ' + tokens.colorBrandStroke2, backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1, ':hover:enabled': { backgroundColor: tokens.colorBrandBackground2Hover },
  },
  figures: { display: 'flex', gap: '4px 14px', alignItems: 'center', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground2, lineHeight: 1.5 },
  warning: { color: tokens.colorPaletteDarkOrangeForeground2 },
  details: { marginLeft: 'auto', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px' },
  section: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '12px' },
  row: {
    display: 'flex', justifyContent: 'space-between', gap: '6px 12px', flexWrap: 'wrap',
    fontVariantNumeric: 'tabular-nums', borderBottom: '1px solid ' + tokens.colorNeutralStroke2, paddingBottom: '6px',
  },
  samples: {
    display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: '8px 12px', alignItems: 'baseline',
    overflowWrap: 'anywhere', maxHeight: '24vh', overflowY: 'auto', padding: '8px 12px',
    backgroundColor: tokens.colorNeutralBackground2, borderRadius: tokens.borderRadiusMedium,
  },
});

export function MeasurementDetails({ report, lang }: Pick<Props, 'report' | 'lang'>) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const { allocation, allocated_view: measured } = report;
  if (allocation?.status !== 'measured' || !measured) return null;
  const usage = measured.tree.usage;
  const labels = {
    offline: zh ? '脱机或占位项' : 'Offline or placeholder',
    reparse: zh ? '重解析点' : 'Reparse point',
    unreadable: zh ? '无法读取' : 'Unreadable',
    unmeasured: zh ? '未测得占用' : 'Unmeasured',
  };
  const counters = [
    [zh ? '多硬链接文件（去重后）' : 'Files with multiple hard links, counted once',
      measured.linked_files.toLocaleString() + ' · ' + formatBytes(measured.linked_bytes)],
    [zh ? '已合并的重复链接' : 'Duplicate links excluded', allocation.hard_link_aliases],
    [zh ? '扫描范围内未找齐链接' : 'Files with links outside the scanned set',
      usage && usage.shared_files.toLocaleString() + ' · ' + formatBytes(usage.shared_bytes)],
    [zh ? '稀疏文件' : 'Sparse files', usage?.sparse_files],
    [zh ? '压缩文件' : 'Compressed files', usage?.compressed_files],
    [labels.offline, usage?.offline_entries],
    [labels.reparse, usage?.reparse_entries],
    [labels.unreadable, allocation.unreadable_entries],
    [labels.unmeasured, allocation.unmeasured_files],
  ] as const;
  return <>
    <Text block className={styles.muted}>
      {zh ? '逻辑大小按路径累计文件长度。实际占用只计已测得的 NTFS 文件数据分配量。稀疏或压缩文件可能小于逻辑大小。'
        : 'Logical size adds up file lengths by path. Allocated size counts measured NTFS file data. Sparse or compressed files may use less space.'}
    </Text>
    <Text block className={styles.muted} style={{ marginTop: 8 }}>
      {zh ? '目录中的文件数按路径统计。硬链接的占用只计一次，列在共同父目录下。未找齐的链接归入扫描根目录。移除一个链接后，其他链接仍可占用空间。'
        : 'Folder file counts include all paths. Hard links count once toward allocation under their common parent. Incomplete link sets appear at the scan root. Other links can keep the space in use after one is removed.'}
    </Text>
    <div className={styles.section}>
      {counters.map(([label, value]) => <div key={label} className={styles.row}>
        <span>{label}</span><strong>{value?.toLocaleString() ?? '—'}</strong>
      </div>)}
    </div>
    <div className={styles.section}>
      <Text size={200} className={styles.muted}>
        {zh ? '脱机项和重解析点会跳过。无法读取或未测得占用时，只展示已测部分。实际占用不能用于预测可释放空间。'
          : 'Offline entries and reparse points are skipped. Incomplete totals only include measured data. Allocated size does not predict space you can reclaim.'}
      </Text>
      {measured.skipped_samples.length > 0 && <>
        <Text weight="semibold">{zh ? '跳过或未测得的路径示例' : 'Examples of skipped or unmeasured paths'}</Text>
        <div className={styles.samples}>
          {measured.skipped_samples.map(({ path, kind }, i) =>
            <div key={i} style={{ display: 'contents' }}>
              <Text size={200} className={styles.muted}>{labels[kind]}</Text>
              <Text size={200} font="monospace">{path}</Text>
            </div>)}
        </div>
      </>}
    </div>
  </>;
}

export function DiskUsageSummary({ report, allocated, stale, busy, lang, onChange, onMeasure }: Props) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const zh = lang === 'zh';
  const logical = zh ? '逻辑大小' : 'Logical size';
  const actual = zh ? '实际占用' : 'Allocated';
  const { allocation, allocated_view: view } = report;
  const measured = allocation?.status === 'measured' ? allocation : null;
  const usage = view?.tree.usage;
  const incomplete = measured && (measured.unmeasured_files > 0 || measured.unreadable_entries > 0);
  const skipped = usage && usage.offline_entries + usage.reparse_entries;
  const measuredLabel = measured && (incomplete && measured.allocated_bytes === 0 ? '—' : formatBytes(measured.allocated_bytes));
  return <div className={styles.bar}>
    {measured && view ? (
      <div role="group" className={styles.group} aria-label={zh ? '切换大小统计方式' : 'Size used for rankings and treemap'}>
        {[false, true].map((allocatedOption) => (
          <button type="button" key={String(allocatedOption)} aria-pressed={allocatedOption === allocated}
            className={mergeClasses(styles.option, allocatedOption === allocated && styles.chosen)}
            disabled={busy} onClick={() => onChange(allocatedOption)}>
            <span>{allocatedOption ? actual : logical}</span>
            <strong>{allocatedOption ? measuredLabel : formatBytes(report.total_bytes)}</strong>
            {allocatedOption && incomplete && <Badge size="small" appearance="tint" color="warning">
              {zh ? '部分' : 'Partial'}
            </Badge>}
          </button>
        ))}
      </div>
    ) : <>
      <span>{logical} <strong>{formatBytes(report.total_bytes)}</strong></span>
      {measured && <span>{actual} <strong>{measuredLabel}</strong></span>}
      {!measured && allocation?.status !== 'unsupported_file_system' && <Button size="small" disabled={busy}
        onClick={onMeasure} title={report.root_path}>{zh ? '重新扫描并测量占用' : 'Rescan with allocation'}</Button>}
    </>}
    <div className={styles.figures}>
      <span>{zh ? '文件' : 'Files'} <strong>{report.total_files.toLocaleString()}</strong></span>
      <span>{zh ? '目录' : 'Folders'} <strong>{report.total_dirs.toLocaleString()}</strong></span>
      <Text size={200}>{report.elapsed_ms.toLocaleString()} ms</Text>
    </div>
    {measured && view && <div className={styles.details}>
      <Text size={200}>
        {!allocated && (zh ? '按路径计数 · ' : 'Counted by path · ')}
        {zh ? `实际占用已合并 ${measured.hard_link_aliases.toLocaleString()} 个重复链接`
          : `${measured.hard_link_aliases.toLocaleString()} duplicate links excluded from allocation`}
        {!!skipped && (zh ? ` · 跳过 ${skipped.toLocaleString()} 项` : ` · ${skipped.toLocaleString()} skipped`)}
      </Text>
      <Button size="small" appearance="subtle" icon={<Info16Regular />} onClick={() => setOpen(true)}>
        {zh ? '测量详情' : 'Details'}
      </Button>
      <Dialog open={open} onOpenChange={(_, data) => setOpen(data.open)}>
        <DialogSurface className="dn-dialog">
          <DialogBody>
            <DialogTitle>{zh ? 'NTFS 占用测量详情' : 'NTFS allocation details'}</DialogTitle>
            <DialogContent><MeasurementDetails report={report} lang={lang} /></DialogContent>
            <DialogActions><Button onClick={() => setOpen(false)}>{zh ? '关闭' : 'Close'}</Button></DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>}
    {allocation?.status === 'unsupported_file_system' && (
      <Text size={200}>{zh ? '仅 NTFS 支持实际占用测量，已显示逻辑大小。' : 'Allocation requires NTFS. Showing logical sizes.'}</Text>
    )}
    {allocation?.status === 'unavailable' && (
      <Text size={200} className={styles.warning}>{zh ? '无法读取卷信息，已显示逻辑大小。' : 'Volume information unavailable. Showing logical sizes.'}</Text>
    )}
    {stale && <Text size={200} className={styles.warning}>
      {zh ? '文件已变更，已切回逻辑大小。请重新分析以更新占用。' : 'Files changed. Showing logical sizes until the next measurement.'}
    </Text>}
  </div>;
}
