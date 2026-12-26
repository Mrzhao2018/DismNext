import { Badge, Text, makeStyles, tokens } from '@fluentui/react-components';
import { Warning20Regular } from '@fluentui/react-icons';
import { formatBytes, pickText, type CleanupExecutionReport, type Lang, type RuleCleanOutcome } from '../api';

const useStyles = makeStyles({
  summary: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 18px', padding: '12px 14px',
    backgroundColor: tokens.colorNeutralBackground2, borderRadius: tokens.borderRadiusMedium,
    fontVariantNumeric: 'tabular-nums',
  },
  metric: { display: 'flex', flexDirection: 'column', gap: '3px', flex: '1 1 auto' },
  muted: { color: tokens.colorNeutralForeground2 },
  item: {
    display: 'flex', flexDirection: 'column', gap: '5px', padding: '12px 0',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2, overflowWrap: 'anywhere',
  },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 12px' },
  warning: { color: tokens.colorStatusDangerForeground1, fontWeight: tokens.fontWeightSemibold },
  irreversible: {
    display: 'flex', alignItems: 'flex-start', gap: '9px', marginTop: '4px',
    padding: '10px 12px', borderRadius: tokens.borderRadiusMedium,
    color: tokens.colorStatusDangerForeground1, backgroundColor: tokens.colorStatusDangerBackground1,
    '& svg': { flexShrink: 0, marginTop: '2px' },
  },
  errors: { color: tokens.colorPaletteRedForeground1, margin: 0, paddingLeft: '20px' },
  disclosure: { cursor: 'pointer', paddingTop: '10px', color: tokens.colorNeutralForeground2 },
  summaryNote: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '10px' },
});

const kinds = ['permanent_delete', 'recycle', 'remove_driver'] as const;

function hasImpact(row: RuleCleanOutcome) {
  return !!(row.deleted_files || row.skipped_locked_files || row.skipped_protected_files
    || row.failed_files || row.errors.length || row.review?.directories
    || row.review?.skipped_changed || row.review?.skipped_missing
    || kinds.some((kind) => row.actions[kind].count));
}

interface Props {
  lang: Lang;
  report: CleanupExecutionReport;
  confirming?: boolean;
}

export function CleanupDetails({ lang, report, confirming = false }: Props) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const labels = report.dry_run
    ? {
        permanent_delete: zh ? '将永久删除' : 'Permanently delete',
        recycle: zh ? '将移入回收站' : 'Move to Recycle Bin',
        remove_driver: zh ? '将卸载驱动包' : 'Remove driver packages',
      }
    : {
        permanent_delete: zh ? '已永久删除' : 'Permanently deleted',
        recycle: zh ? '已移入回收站' : 'Moved to Recycle Bin',
        remove_driver: zh ? '已卸载驱动包' : 'Driver packages removed',
      };
  const failed = report.outcomes.reduce((total, row) => total + row.failed_files, 0);
  const impact = report.outcomes.filter(hasImpact);
  const empty = report.outcomes.filter((row) => !hasImpact(row));
  const render = (row: RuleCleanOutcome) => (
    <div key={row.id} className={styles.item}>
      <div className={styles.line}>
        <Text weight="semibold">{pickText(row.name, lang)}</Text>
        {row.level !== null && row.level <= 1 &&
          <Badge appearance="tint" color={row.level === 0 ? 'danger' : 'warning'}>
            {row.level === 0 ? (zh ? '高风险' : 'High risk') : (zh ? '谨慎' : 'Caution')}
          </Badge>}
        <Text size={200} className={styles.muted}>{row.id}</Text>
      </div>
      <div className={styles.line}>
        {kinds.map((kind) => {
          const { count, bytes } = row.actions[kind];
          return count > 0 && <Text key={kind} weight="semibold" size={200}>
            {labels[kind]} {count.toLocaleString()} · {formatBytes(bytes)}
          </Text>;
        })}
        {row.skipped_locked_files > 0 &&
          <Text size={200}>{zh ? '占用跳过' : 'Locked'} {row.skipped_locked_files}</Text>}
        {row.skipped_protected_files > 0 &&
          <Text size={200}>{zh ? '受保护跳过' : 'Protected'} {row.skipped_protected_files}</Text>}
        {!!row.review?.directories && <Text size={200}>
          {report.dry_run ? (zh ? '待检查是否为空的目录' : 'Check for empty directories')
            : (zh ? '已移除空目录' : 'Empty directories removed')} {row.review.directories}
        </Text>}
        {!!row.review?.skipped_changed && <Text size={200}>{zh ? '已变更跳过' : 'Changed'} {row.review.skipped_changed}</Text>}
        {!!row.review?.skipped_missing && <Text size={200}>{zh ? '已移走跳过' : 'Missing'} {row.review.skipped_missing}</Text>}
        {row.failed_files > 0 && <Text size={200} weight="semibold">{zh ? '失败' : 'Failed'} {row.failed_files}</Text>}
        {!hasImpact(row) && <Text size={200}>{zh ? '无待处理目标' : 'No assigned targets'}</Text>}
      </div>
      {confirming && row.description && <Text size={200} className={styles.muted}>{pickText(row.description, lang)}</Text>}
      {confirming && row.warning && <Text size={300} className={styles.warning}>{pickText(row.warning, lang)}</Text>}
      {(row.errors.length > 0 || row.failed_files > 0) && (
        <ul className={styles.errors}>
          {row.errors.map((error, index) => <li key={index}><Text size={200}>{error}</Text></li>)}
          {row.failed_files > row.errors.length && <li><Text size={200}>
            {zh ? `另有 ${row.failed_files - row.errors.length} 项失败` : `${row.failed_files - row.errors.length} more failures`}
          </Text></li>}
        </ul>
      )}
    </div>
  );

  return <>
    <div className={styles.summary}>
      <div className={styles.metric}>
        <Text size={200} className={styles.muted}>
          {report.dry_run ? (zh ? '各盘预计处理' : 'Planned across drives') : (zh ? '各盘已处理' : 'Processed across drives')}
        </Text>
        <Text size={500} weight="bold">{formatBytes(report.total_deleted_bytes)}</Text>
      </div>
      <div className={styles.metric}>
        <Text size={200} className={styles.muted}>{zh ? '目标数量' : 'Targets'}</Text>
        <Text size={400} weight="semibold">{report.total_deleted_files.toLocaleString()}</Text>
      </div>
      <div className={styles.metric}>
        <Text size={200} className={styles.muted}>{zh ? '跳过' : 'Skipped'}</Text>
        <Text size={400} weight="semibold">{report.total_skipped_files.toLocaleString()}</Text>
      </div>
      {failed > 0 && <div className={styles.metric}>
        <Text size={200} className={styles.muted}>{zh ? '失败' : 'Failed'}</Text>
        <Text size={400} weight="semibold" className={styles.warning}>{failed}</Text>
      </div>}
    </div>
    <div className={styles.summaryNote}>
      {confirming && <Text size={200} className={styles.muted}>
        {zh ? '仅处理本次核对的目标，执行前会跳过已变更、移走或被占用的项目。计划 5 分钟内有效。'
          : 'Only reviewed targets qualify. Changed, missing and locked items are skipped. This plan expires in 5 minutes.'}
      </Text>}
      {report.dry_run && !confirming && <Text size={200}>
        {zh ? '模拟完成，未更改文件。核对清理时会重新检查目标。'
          : 'Simulation complete. No files changed. Targets will be checked again during review.'}
      </Text>}
      {report.dry_run && kinds.map((kind) => {
        const count = report.outcomes.reduce((sum, row) => sum + row.actions[kind].count, 0);
        if (!count) return null;
        const detail = labels[kind] + (zh ? ' ' + count.toLocaleString() + ' 项' : ' · ' + count.toLocaleString());
        if (kind === 'recycle') return <Text key={kind} weight="semibold">{detail}</Text>;
        return <div className={styles.irreversible} key={kind}>
          <Warning20Regular />
          <Text weight="semibold">{detail}{kind === 'permanent_delete'
            ? (zh ? '，无法从回收站还原。' : '. These items cannot be restored from the Recycle Bin.')
            : (zh ? '，卸载前请先备份驱动。' : '. Back up drivers before uninstalling.')}</Text>
        </div>;
      })}
    </div>
    {impact.sort((a, b) => (a.level ?? 3) - (b.level ?? 3) || b.deleted_bytes - a.deleted_bytes).map(render)}
    {empty.length > 0 && <details>
      <summary className={styles.disclosure}>
        {zh ? `无待处理目标的规则 (${empty.length})` : `Rules with no assigned targets (${empty.length})`}
      </summary>
      {empty.map(render)}
    </details>}
  </>;
}
