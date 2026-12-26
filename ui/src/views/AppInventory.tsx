import type { ReactNode } from 'react';
import { SearchBox, Text, makeStyles, tokens } from '@fluentui/react-components';
import { formatBytes, type DeveloperComponentReport, type Lang } from '../api';

export const useInventoryStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0,
    overflowY: 'auto', fontVariantNumeric: 'tabular-nums', gap: '12px', padding: '16px 18px',
    boxSizing: 'border-box',
    '@media (max-width: 840px)': { padding: '12px' },
  },
  intro: {
    display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center',
    justifyContent: 'center', flex: '1 0 auto', padding: '18px 0', gap: '12px',
  },
  symbol: {
    backgroundColor: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1,
    borderRadius: tokens.borderRadiusXLarge, display: 'grid', placeItems: 'center',
    width: '56px', height: '56px', marginBottom: '4px',
  },
  description: { maxWidth: '560px', color: tokens.colorNeutralForeground2, lineHeight: tokens.lineHeightBase400 },
  actions: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center' },
  heading: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0, flex: '1 1 350px' },
  controls: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
    gap: '8px 12px',
  },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px' },
  muted: { color: tokens.colorNeutralForeground2, fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200 },
  search: { width: '100%', maxWidth: '300px', minWidth: 0, flex: '1 1 210px' },
  list: {
    display: 'flex', flexDirection: 'column', minHeight: '184px', flex: 1,
    borderTop: '1px solid ' + tokens.colorNeutralStroke2, overflowY: 'auto',
  },
  row: {
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
    overflowWrap: 'anywhere', ':hover': { backgroundColor: tokens.colorNeutralBackground2 },
  },
  details: {
    padding: '12px 16px 14px 36px', display: 'flex', flexDirection: 'column',
    gap: '6px', overflowWrap: 'anywhere', backgroundColor: tokens.colorNeutralBackground2,
    '@media (max-width: 840px)': { padding: '12px' },
  },
  path: {
    color: tokens.colorNeutralForeground2, fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200,
    overflowWrap: 'anywhere', userSelect: 'text',
  },
  empty: {
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    padding: '24px', gap: '12px', flex: 1, textAlign: 'center', color: tokens.colorNeutralForeground2,
  },
  track: {
    display: 'block', height: '4px', borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorNeutralBackground4, overflow: 'hidden',
  },
  bar: { display: 'block', height: '100%', backgroundColor: tokens.colorBrandBackground },
});

interface HeaderProps {
  lang: Lang;
  report?: Pick<DeveloperComponentReport, 'allocated_bytes' | 'file_count' | 'hard_link_aliases'>;
  icon: ReactNode;
  title: string;
  introduction: string;
  guidance: string;
  children: ReactNode;
  status: ReactNode;
}

export function InventoryHeader({ lang, report, icon, title, introduction, guidance, children, status }: HeaderProps) {
  const styles = useInventoryStyles();
  const zh = lang === 'zh';
  if (!report) return (
    <div className={styles.intro}>
      <div className={styles.symbol} aria-hidden="true">{icon}</div>
      <Text size={500} weight="semibold">{title}</Text>
      <Text className={styles.description}>{introduction}</Text>
      <div className={styles.actions}>{children}</div>
      {status}
    </div>
  );
  const files = report.file_count.toLocaleString();
  const links = report.hard_link_aliases.toLocaleString();
  return <>
    <div className={styles.controls}>
      <div className={styles.heading}>
        <div className={styles.line}>
          <Text weight="semibold">{zh ? 'NTFS 实测占用' : 'NTFS allocation'}</Text>
          <Text weight="bold" size={500}>{report.allocated_bytes === null ? '—' : formatBytes(report.allocated_bytes)}</Text>
          <span className={styles.muted}>
            {zh ? files + ' 个文件 · 已去重 ' + links + ' 个硬链接' : files + ' files · ' + links + ' hard-link aliases excluded'}
          </span>
        </div>
        <span className={styles.muted}>{guidance}</span>
      </div>
      <div className={styles.actions}>{children}</div>
    </div>
    {status}
  </>;
}

export function InventorySearch({ lang, label, placeholder, value, onChange }: {
  lang: Lang; label: string; placeholder: string; value: string; onChange: (value: string) => void;
}) {
  const styles = useInventoryStyles();
  return (
    <SearchBox className={styles.search} aria-label={label} placeholder={placeholder}
      value={value} onChange={(_, data) => onChange(data.value)}
      dismiss={{ 'aria-label': lang === 'zh' ? '清空搜索' : 'Clear search' }} />
  );
}
