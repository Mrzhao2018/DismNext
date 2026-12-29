import { Text, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { CheckmarkCircle16Regular, Circle16Regular } from '@fluentui/react-icons';
import {
  formatBytes, type CleanupRuleEntry, type CleanupScanSummary, type CleanupScope, type Lang, type PackageInventory,
} from '../api';
import { calculateSelectedBytes, isCleanupRule, isReadOnlyRule, isRecommendedRule } from '../cleanupSelection';
import { PackageInventoryButton } from './PackageInventoryButton';

interface Props {
  entries: CleanupRuleEntry[];
  selected: CleanupRuleEntry[];
  summary: CleanupScanSummary | null;
  scope: CleanupScope;
  lang: Lang;
  recommendedBytes: number | null;
  inventory?: PackageInventory;
  busy: boolean;
  visible: boolean;
  onPreset: (mode: 'recommended' | 'standard') => void;
}

const useStyles = makeStyles({
  label: { color: tokens.colorNeutralForeground2 },
  block: { display: 'flex', flexDirection: 'column', gap: '7px' },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 12px' },
  bar: {
    display: 'flex', gap: '3px', height: '8px', borderRadius: '4px', overflow: 'hidden', margin: '4px 0',
  },
  legend: { display: 'inline-flex', alignItems: 'center', gap: '5px', color: tokens.colorNeutralForeground2 },
  dot: { width: '8px', height: '8px', borderRadius: '50%' },
  preset: {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', cursor: 'pointer',
    border: 'none', borderRadius: tokens.borderRadiusMedium, font: 'inherit', color: 'inherit',
    textAlign: 'left', backgroundColor: tokens.colorNeutralBackground2,
    ':hover': { backgroundColor: tokens.colorNeutralBackground2Hover },
    ':disabled': { opacity: 0.7, cursor: 'default' },
  },
  chosen: { backgroundColor: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1 },
  presetName: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 },
  note: {
    borderTop: '1px solid ' + tokens.colorNeutralStroke2, paddingTop: '10px',
    color: tokens.colorNeutralForeground2, fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200,
  },
  toggle: { cursor: 'pointer', color: tokens.colorBrandForeground1, marginBottom: '4px' },
});

export function CleanupOverview({
  entries, selected, summary, scope, lang, recommendedBytes, inventory, busy, visible, onPreset,
}: Props) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const manual = scope !== 'all';
  const regular = entries.filter(({ rule }) => isCleanupRule(rule));
  const matches = regular.filter(({ rule }) => rule.cleanable_count > 0);
  const readOnly = entries.filter(({ rule }) => isReadOnlyRule(rule)).length;
  const system = entries.length - regular.length - readOnly;
  const levels = [
    { level: 3, label: zh ? '推荐' : 'Recommended', color: tokens.colorPaletteGreenBackground3 },
    { level: 2, label: zh ? '可选' : 'Optional', color: tokens.colorBrandBackground },
    { level: 1, label: zh ? '谨慎' : 'Caution', color: tokens.colorPaletteMarigoldBackground3 },
    { level: 0, label: zh ? '高风险' : 'High risk', color: tokens.colorPaletteRedBackground3 },
  ].map((item) => ({ ...item, count: regular.filter(({ rule }) => rule.level === item.level).length }))
    .filter((item) => item.count > 0);
  const standard = regular.filter(({ rule }) => rule.level >= 2);
  const presets = [
    {
      key: 'recommended', label: zh ? '推荐项' : 'Recommended', level: 'L3',
      entries: regular.filter(({ rule }) => isRecommendedRule(rule)), bytes: recommendedBytes,
    },
    {
      key: 'standard', label: zh ? '标准清理' : 'Standard', level: 'L2 + L3',
      entries: standard, bytes: calculateSelectedBytes(standard, summary),
    },
  ] as const;

  return <>
    <div className={styles.block}>
      <Text weight="semibold">{summary ? (zh ? '全部候选' : 'All candidates') : (zh ? '清理概览' : 'Overview')}</Text>
      <div className={styles.line}>
        <Text size={600} weight="bold">{summary ? formatBytes(summary.cleanable_bytes) : regular.length}</Text>
        {!summary && <Text className={styles.label}>{zh ? '条清理规则' : 'cleanup rules'}</Text>}
        {summary && <Text className={styles.label} size={200}>
          {zh ? `${matches.length} / ${regular.length} 条规则命中` : `${matches.length} of ${regular.length} rules matched`}
        </Text>}
      </div>
      {!manual && regular.length > 0 && <>
        <div className={styles.bar} aria-hidden="true">
          {levels.map(({ level, count, color }) =>
            <span key={level} style={{ flex: count, backgroundColor: color }} />)}
        </div>
        <div className={styles.line}>
          {levels.map(({ level, count, label, color }) =>
            <Text key={level} size={200} className={styles.legend}>
              <span className={styles.dot} style={{ backgroundColor: color }} />{label} {count}
            </Text>)}
        </div>
      </>}
      {system > 0 && <Text size={200} className={styles.label}>
        {zh ? `另有 ${system} 项系统任务，需单独运行。` : `${system} separate system tasks require individual review.`}
      </Text>}
      {readOnly > 0 && <Text size={200} className={styles.label}>
        {zh ? 'Windows Installer 缓存仅供查看，不计入清理候选。'
          : 'Windows Installer caches are read-only and excluded from cleanup.'}
      </Text>}
    </div>
    {!manual ? <>
      <div className={styles.block}>
        <Text weight="semibold">{zh ? '快速勾选' : 'Quick selection'}</Text>
        {presets.map((preset) => {
          const chosen = selected.length > 0 && selected.length === preset.entries.length
            && selected.every((e) => preset.entries.includes(e));
          return (
            <button type="button" key={preset.key} className={mergeClasses(styles.preset, chosen && styles.chosen)}
              aria-pressed={chosen} disabled={busy || !preset.entries.length} onClick={() => onPreset(preset.key)}>
              {chosen ? <CheckmarkCircle16Regular /> : <Circle16Regular />}
              <span className={styles.presetName}>
                <Text weight="semibold">{preset.label}</Text>
                <Text size={200} className={styles.label}>
                  {preset.level} · {zh ? `${preset.entries.length} 条` : `${preset.entries.length} rules`}
                </Text>
              </span>
              {summary && preset.bytes !== null && <Text weight="semibold">{formatBytes(preset.bytes)}</Text>}
            </button>
          );
        })}
      </div>
      <Text size={200} className={styles.note}>
        {zh ? '快速勾选会替换当前选择。各盘合计按目标去重，推荐项不含系统任务。'
          : 'Presets replace the current selection. Totals count shared targets once across drives. Recommendations exclude system tasks.'}
      </Text>
    </> : <>
      <Text size={200} className={styles.label}>
        {summary ? (zh ? '手动勾选后可先模拟清理。相同目标只计一次。'
          : 'Select rules manually to simulate cleanup. Shared targets count once.')
          : (zh ? '扫描当前范围后手动勾选。点击规则可单独预览。'
            : 'Scan this scope to enable manual selection. Open any rule to preview it.')}
      </Text>
      <div className={styles.block}>
        <Text weight="semibold">{zh ? '清理条件' : 'Eligibility'}</Text>
        {scope === 'apps' ? <>
          <Text size={200} className={styles.label}>
            {zh ? '应用缓存至少 7 天未修改。PowerToys 安装包必须低于本机版本，且至少 30 天未修改。'
              : 'App caches must be unchanged for 7 days. PowerToys installers must be older than the installed version and unchanged for 30 days.'}
          </Text>
          {visible && <PackageInventoryButton lang={lang} inventory={inventory} scanned={!!summary} />}
        </> : <>
          <Text size={200} className={styles.label}>
            {zh ? '缓存至少 7 天未修改。清理后可能需要重新下载依赖或编译，离线构建可能失败。'
              : 'Caches must be unchanged for 7 days. You may need to download dependencies or rebuild. Offline builds may fail.'}
          </Text>
          <details className={styles.note}>
            <summary className={styles.toggle}>
              {zh ? '保留内容与 uv、pnpm 共享仓库' : 'What stays, including uv and pnpm stores'}
            </summary>
            {zh ? '保留 node_modules、_npx、虚拟环境、工具链、uv 缓存和 pnpm 共享仓库。可在终端手动运行 '
              : 'Keeps node_modules, _npx, virtual environments, toolchains, uv caches and the pnpm store. In a terminal you can run '}
            <code>uv cache prune</code>{zh ? ' 或 ' : ' or '}<code>pnpm store prune</code>
            {zh ? '。uv 清理可能移除集中存放的项目环境，后续需要重建。DismNext 不会自动执行这些命令。'
              : '. uv may remove centrally stored project environments that will need to be rebuilt. DismNext does not run these commands.'}
          </details>
        </>}
      </div>
    </>}
  </>;
}
