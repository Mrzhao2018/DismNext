import {
  Button, Checkbox, Input, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner,
  Text, makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import {
  Apps20Regular, ArrowLeft20Regular, ArrowRight20Regular, ChevronDown16Regular, DesktopToolbox20Regular,
  DocumentCopy24Regular, Folder20Regular, FolderList20Regular, FolderPerson20Regular,
  FolderSync20Regular, HardDrive20Regular, History20Regular, History24Regular, Save20Regular,
  Search20Regular,
} from '@fluentui/react-icons';
import { pickText, type DiskPreset, type Lang } from '../api';

const useStyles = makeStyles({
  landing: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0, flexShrink: 0 },
  card: {
    minWidth: 0, backgroundColor: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusLarge,
    boxShadow: tokens.shadow2, padding: '20px 24px',
    '@media (max-width: 720px)': { padding: '16px' },
  },
  hero: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 22%', alignItems: 'center',
    gap: '24px', padding: '26px 28px',
    backgroundImage: 'linear-gradient(110deg, transparent 50%, ' + tokens.colorBrandBackground2 + ' 130%)',
    '@media (max-width: 1090px)': { gridTemplateColumns: 'minmax(0, 1fr)', padding: '22px' },
    '@media (max-width: 720px)': { padding: '16px' },
  },
  art: {
    display: 'block', width: '100%', maxHeight: '164px',
    '@media (max-width: 1090px)': { display: 'none' },
  },
  controls: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: '12px' },
  description: { color: tokens.colorNeutralForeground2, marginTop: '6px', lineHeight: 1.5 },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, lineHeight: 1.5 },
  line: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 },
  row: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', minWidth: 0 },
  path: { flex: '1 1 200px', minWidth: 0, '& input': { minWidth: 0, fontFamily: tokens.fontFamilyMonospace } },
  analyze: { minWidth: '120px', paddingInline: '20px' },
  compact: {
    padding: '12px 14px', flexShrink: 0,
    '@media (max-height: 760px)': { padding: '8px 10px', gap: '5px' },
  },
  presetMenu: { minWidth: '54px', paddingInline: '8px' },
  presets: { display: 'flex', flexDirection: 'column', gap: '14px' },
  folders: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 164px), 1fr))',
    gap: '10px',
  },
  button: {
    appearance: 'none', color: tokens.colorNeutralForeground1, font: 'inherit', textAlign: 'left',
    border: 'none', cursor: 'pointer', minWidth: 0, display: 'flex', alignItems: 'center',
    gap: '12px', ':disabled': { cursor: 'default', color: tokens.colorNeutralForegroundDisabled },
    ':focus-visible': { outline: '2px solid ' + tokens.colorBrandStroke1, outlineOffset: '2px' },
  },
  quick: {
    padding: '14px', borderRadius: tokens.borderRadiusMedium, flexDirection: 'column',
    alignItems: 'stretch', gap: '8px', backgroundColor: tokens.colorNeutralBackground2,
    ':hover:enabled': { backgroundColor: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1 },
  },
  icon: { color: tokens.colorBrandForeground1, display: 'inline-flex', flexShrink: 0 },
  directory: {
    display: 'block', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
    textAlign: 'left', direction: 'rtl', unicodeBidi: 'isolate',
  },
  tools: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '16px' },
  tool: {
    ':hover:enabled': { backgroundColor: tokens.colorNeutralBackground1Hover, color: tokens.colorBrandForeground1 },
  },
  toolIcon: {
    display: 'grid', placeItems: 'center', width: '44px', height: '44px', flexShrink: 0,
    borderRadius: tokens.borderRadiusLarge, color: tokens.colorBrandForeground1,
    backgroundColor: tokens.colorBrandBackground2,
  },
});

// The illustration represents a folder and its treemap. It contains no disk measurements.
function FolderArtwork({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 224 168" className={className} aria-hidden="true" fill="none">
      <circle cx="111" cy="83" r="77" fill={tokens.colorBrandBackground2} />
      <g transform="rotate(-7 96 76)">
        <path d="M30 48q0-10 10-10h32l12 11h76q10 0 10 10v69H30Z" fill={tokens.colorBrandBackground} />
        <rect x="36" y="57" width="139" height="79" rx="10" fill={tokens.colorNeutralBackground1} />
        <rect x="43" y="64" width="59" height="65" rx="5" fill={tokens.colorBrandBackground} opacity=".85" />
        <rect x="107" y="64" width="61" height="27" rx="5" fill="#58b9bd" />
        <rect x="107" y="96" width="23" height="33" rx="5" fill="#f7b961" />
        <rect x="135" y="96" width="33" height="33" rx="5" fill="#9582e5" />
      </g>
      <path d="m164 116 27 26" stroke={tokens.colorBrandBackgroundPressed} strokeWidth="13" strokeLinecap="round" />
      <circle cx="146" cy="97" r="32" fill={tokens.colorNeutralBackground1} stroke={tokens.colorBrandBackgroundPressed} strokeWidth="7" />
      <path d="M125 93a22 22 0 0 1 42 0Z" fill="#58b9bd" />
      <path d="M125 99h12v18a22 22 0 0 1-12-18Z" fill="#f7b961" />
      <path d="M143 99h25a22 22 0 0 1-25 20Z" fill="#9582e5" />
      <path d="M190 27v16m-8-8h16m-181 84v10m-5-5h10" stroke={tokens.colorBrandForeground2} strokeWidth="3" strokeLinecap="round" />
      <circle cx="26" cy="31" r="4" fill="#58b9bd" />
    </svg>
  );
}

const isDrive = (preset: DiskPreset) => /^[a-z]:[\\/]?$/i.test(preset.path);

function presetIcon(preset: DiskPreset) {
  if (isDrive(preset)) return <HardDrive20Regular />;
  if (preset.label.en === 'User Profile') return <FolderPerson20Regular />;
  if (preset.label.en === 'ProgramData') return <Apps20Regular />;
  if (preset.label.en === 'Windows SystemTemp') return <DesktopToolbox20Regular />;
  if (preset.label.en.endsWith('Roaming')) return <FolderSync20Regular />;
  return <Folder20Regular />;
}

export function scanPath(value: string) {
  const path = value.trim().replace(/^"([^"]+)"$/, '$1');
  return /^[a-z]:$/i.test(path) ? path + '\\' : path;
}

interface Props {
  lang: Lang;
  presets: DiskPreset[];
  compact: boolean;
  busy: boolean;
  target: string;
  measure: boolean;
  scanning: boolean;
  onTarget: (path: string) => void;
  onMeasure: (enabled: boolean) => void;
  onAnalyze: (target: string, save?: boolean) => void;
  onDuplicates: (target: string) => void;
  onHistory: () => void;
  onBack: () => void;
}

export function DiskScanControls({
  lang, presets, compact, busy, target, measure, scanning, onTarget, onMeasure, onAnalyze,
  onDuplicates, onHistory, onBack,
}: Props) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const drives = presets.filter(isDrive);
  const folders = presets.filter((p) => !isDrive(p));
  const path = scanPath(target);
  const disabled = busy || !path;
  const locations = zh ? '快捷位置' : 'Quick locations';
  const history = zh ? '空间变化' : 'Space changes';
  const back = zh ? '返回快捷位置' : 'Back to locations';
  const save = (
    <Button disabled={disabled} icon={<Save20Regular />} appearance={compact ? 'secondary' : 'subtle'}
      onClick={() => onAnalyze(path, true)}
      title={zh ? '在本机保存目录和大文件路径及逻辑大小，便于对比变化' : 'Save folder and large file paths and logical sizes locally for comparison'}>
      {zh ? '分析并记录' : 'Analyze & save'}
    </Button>
  );
  const ntfs = (
    <Checkbox checked={measure} disabled={busy} onChange={(_, data) => onMeasure(data.checked === true)}
      label={compact ? (zh ? '下次测量 NTFS 占用' : 'Measure NTFS on next scan')
        : (zh ? '同时测量 NTFS 实际占用' : 'Also measure NTFS allocation')}
      title={zh ? '额外读取每个文件的分配信息并对硬链接去重，扫描可能更慢。' : 'Measure file allocation and deduplicate hard links. This may take longer.'} />
  );
  const input = (
    <Input className={styles.path} size={compact ? 'medium' : 'large'} contentBefore={<Folder20Regular />}
      aria-label={zh ? '扫描路径' : 'Scan path'} disabled={busy}
      placeholder={zh ? '输入盘符或目录，例如 C:\\Users' : 'Enter a drive or folder, e.g. C:\\Users'}
      value={target} onChange={(_, data) => onTarget(data.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && !disabled) onAnalyze(path);
      }} />
  );
  const analyze = (
    <Button size={compact ? 'medium' : 'large'} appearance="primary" className={compact ? undefined : styles.analyze}
      icon={scanning ? <Spinner size="tiny" /> : <Search20Regular />} disabled={disabled} onClick={() => onAnalyze(path)}>
      {scanning ? (zh ? '分析中…' : 'Analyzing…') : (zh ? '开始分析' : 'Analyze')}
    </Button>
  );
  if (compact) return (
    <div className={mergeClasses(styles.card, styles.compact, styles.line)}>
      <Button appearance="subtle" disabled={busy} icon={<ArrowLeft20Regular />} title={back} aria-label={back}
        onClick={onBack} />
      {presets.length > 0 && <Menu>
        <MenuTrigger disableButtonEnhancement>
          <Button className={styles.presetMenu} icon={<FolderList20Regular />} disabled={busy} title={locations} aria-label={locations}>
            <ChevronDown16Regular />
          </Button>
        </MenuTrigger>
        <MenuPopover>
          <MenuList aria-label={locations}>
            {presets.map((preset) => (
              <MenuItem key={preset.path} icon={presetIcon(preset)} title={preset.path}
                onClick={() => onAnalyze(preset.path)}>{pickText(preset.label, lang)}</MenuItem>
            ))}
          </MenuList>
        </MenuPopover>
      </Menu>}
      {input}
      {analyze}
      {save}
      {ntfs}
      <Button icon={<History20Regular />} appearance="subtle" disabled={busy} onClick={onHistory}>{history}</Button>
    </div>
  );
  return (
    <div className={styles.landing}>
      <section className={mergeClasses(styles.card, styles.hero)}>
        <div className={styles.controls}>
          <div>
            <Text as="h2" block size={500} weight="semibold">{zh ? '选择扫描位置' : 'Choose a drive or folder'}</Text>
            <Text block className={styles.description}>
              {zh ? '默认按逻辑大小分析。勾选实际占用后，扫描会稍慢，但能对硬链接去重，并在两种大小间切换。'
                : 'Scans use logical size by default. Measuring allocation takes longer, counts hard links once and lets you switch between both views.'}
            </Text>
          </div>
          <div className={styles.row}>{input}{analyze}</div>
          <div className={styles.line}>
            {ntfs}
            {save}
            <span className={styles.muted}>{zh ? '仅“分析并记录”保存逻辑大小' : 'Only Analyze & save records logical sizes'}</span>
          </div>
        </div>
        <FolderArtwork className={styles.art} />
      </section>
      {presets.length > 0 && <section className={mergeClasses(styles.card, styles.presets)}>
        <div className={styles.row}>
          <Text as="h3" size={400} weight="semibold">{locations}</Text>
          <span className={styles.muted}>{zh ? '点击位置直接开始分析' : 'Select a location to analyze it now'}</span>
          {drives.length > 0 && <div className={styles.line} style={{ marginLeft: 'auto' }}>
            {drives.map((p) => <Button key={p.path} icon={<HardDrive20Regular />} title={pickText(p.label, lang)}
              disabled={busy} onClick={() => onAnalyze(p.path)}>{p.path.replace(/[\\/]$/, '')}</Button>)}
          </div>}
        </div>
        {folders.length > 0 && <div className={styles.folders}>
          {folders.map((p) => <button type="button" key={p.path} disabled={busy} title={p.path}
            className={mergeClasses(styles.button, styles.quick)} onClick={() => onAnalyze(p.path)}>
            <span className={styles.line} style={{ flexWrap: 'nowrap' }}>
              <span className={styles.icon}>{presetIcon(p)}</span>
              <Text weight="semibold" style={{ overflowWrap: 'anywhere' }}>
                {zh ? p.label.zh.replace(/\s+\(.+\)$/, '')
                  : p.label.en === 'AppData\\Local' ? 'Local data'
                    : p.label.en === 'AppData\\Roaming' ? 'Roaming data'
                      : p.label.en === 'Windows SystemTemp' ? 'System temp' : p.label.en}
              </Text>
            </span>
            <span className={mergeClasses(styles.directory, styles.muted)}><bdi>{p.path}</bdi></span>
          </button>)}
        </div>}
      </section>}
      <div className={styles.tools}>
        <button type="button" className={mergeClasses(styles.card, styles.button, styles.tool)}
          disabled={disabled} title={path} onClick={() => onDuplicates(path)}>
          <span className={styles.toolIcon}><DocumentCopy24Regular /></span>
          <span style={{ flex: 1 }}>
            <Text block weight="semibold">{zh ? '查找重复文件' : 'Find duplicate files'}</Text>
            <span className={styles.muted}>{zh ? '按内容比对所选位置中 ≥ 512 KiB 的文件' : 'Compare files ≥ 512 KiB by content in the selected location'}</span>
          </span>
          <ArrowRight20Regular className={styles.icon} />
        </button>
        <button type="button" className={mergeClasses(styles.card, styles.button, styles.tool)}
          disabled={busy} onClick={onHistory}>
          <span className={styles.toolIcon}><History24Regular /></span>
          <span style={{ flex: 1 }}>
            <Text block weight="semibold">{history}</Text>
            <span className={styles.muted}>{zh ? '对比本机扫描记录，查看目录增长和新增大文件' : 'Compare saved scans to see folder growth and new large files'}</span>
          </span>
          <ArrowRight20Regular className={styles.icon} />
        </button>
      </div>
    </div>
  );
}
