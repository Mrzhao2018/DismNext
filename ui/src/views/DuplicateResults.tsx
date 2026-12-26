import { useMemo } from 'react';
import { Badge, Button, Text, tokens } from '@fluentui/react-components';
import { Delete16Regular, FolderOpen16Regular } from '@fluentui/react-icons';
import { formatBytes, type DuplicateGroup, type Lang } from '../api';
import { VirtualList } from './VirtualList';

type Row =
  | { key: string; group: DuplicateGroup; ready: boolean }
  | { key: string; file: DuplicateGroup['files'][number]; keeper: boolean };

export function DuplicateResults({ groups, lang, busy, onRecycle, onReveal }: {
  groups: DuplicateGroup[];
  lang: Lang;
  busy: boolean;
  onRecycle: (group: DuplicateGroup) => void;
  onReveal: (path: string) => void;
}) {
  const rows = useMemo(() => groups.flatMap((group): Row[] => [
    { key: group.hash_hex, group, ready: group.files.every((file) => file.stamp) },
    ...group.files.map((file, index) => ({
      key: `${group.hash_hex}:${file.path}`,
      file,
      keeper: index === 0,
    })),
  ]), [groups]);
  const zh = lang === 'zh';
  return <VirtualList rows={rows} getKey={(row) => row.key} label={zh ? '重复文件' : 'Duplicate files'}
    estimate={42} gap={2} renderRow={(row) => 'group' in row ? (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        flexWrap: 'wrap', gap: 8, padding: '10px 12px', backgroundColor: tokens.colorNeutralBackground2,
        borderRadius: tokens.borderRadiusMedium,
      }}>
        <Text weight="semibold" style={{ overflowWrap: 'anywhere', flex: '1 1 200px' }}>
          <Badge appearance="tint" color="brand">{row.group.files.length} {zh ? '份' : 'files'}</Badge>
          {' '}{row.group.files[0]?.name}
          <Text block size={200} weight="regular" style={{ color: tokens.colorNeutralForeground2, marginTop: 4 }}>
            {zh ? '每份 ' : 'Each '}{formatBytes(row.group.size_bytes)}
            {' · '}{zh ? '候选副本 ' : 'Copies '}{formatBytes(row.group.wasted_bytes)}
            {!row.ready && (zh ? ' · 部分文件无法核实，请重新扫描' : ' · Some files could not be verified. Scan again.')}
          </Text>
        </Text>
        <Button size="small" icon={<Delete16Regular />}
          disabled={busy || !row.ready} onClick={() => onRecycle(row.group)}>
          {zh ? '复核副本' : 'Review copies'}
        </Button>
      </div>
    ) : (
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        flexWrap: 'wrap', gap: 8, padding: '5px 12px',
        fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2,
      }}>
        <Badge appearance="tint" color={row.keeper ? 'success' : 'informative'}>
          {row.keeper ? (zh ? '保留最新' : 'Keep newest') : (zh ? '副本' : 'Copy')}
        </Badge>
        <span title={row.file.path} style={{
          minWidth: 0, flex: '1 1 150px', overflowWrap: 'anywhere', fontFamily: tokens.fontFamilyMonospace,
        }}>{row.file.path}</span>
        <span style={{ flexShrink: 0 }}>{row.file.modified_date}</span>
        <Button size="small" appearance="subtle" icon={<FolderOpen16Regular />}
          title={zh ? '在资源管理器中定位' : 'Reveal in Explorer'}
          aria-label={(zh ? '定位 ' : 'Reveal ') + row.file.path} onClick={() => onReveal(row.file.path)} />
      </div>
    )} />;
}
