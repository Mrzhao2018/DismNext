import { Badge, Text, tokens } from '@fluentui/react-components';
import { formatBytes, type InstallerCacheStatus, type Lang } from '../api';

export function InstallerCacheDetails({ lang, cache }: { lang: Lang; cache?: InstallerCacheStatus }) {
  const zh = lang === 'zh';
  const measured = (count: number, bytes: number) =>
    count.toLocaleString() + (zh ? ' 个 · ' : count === 1 ? ' file · ' : ' files · ') + formatBytes(bytes);
  const incomplete = [];
  if (cache && !cache.directory_complete) incomplete.push(zh ? '安装缓存目录' : 'installer directory');
  if (cache && !cache.registry_complete) incomplete.push(zh ? '注册表' : 'registry');
  return <>
    <div className="dn-setting">
      <span>{zh ? 'Windows Installer 缓存' : 'Windows Installer cache'}{' '}
        <Badge appearance="tint" color="informative">{zh ? '只读' : 'Read-only'}</Badge>
      </span>
      <strong>{cache && (cache.directory_complete || cache.package_count > 0)
        ? measured(cache.package_count, cache.package_bytes) : '—'}</strong>
    </div>
    {incomplete.length > 0 ? (
      <Text block size={200} style={{ color: tokens.colorPaletteDarkOrangeForeground2 }}>
        {zh ? `${incomplete.join('和')}读取不完整，仅显示已读取的文件，无法核对引用。`
          : `Incomplete ${incomplete.join(' and ')} scan. Only measured files are shown. References could not be verified.`}
      </Text>
    ) : cache && cache.unmatched_count != null && cache.unmatched_bytes != null && (
      <div className="dn-setting">
        <span>{zh ? '未匹配到注册表引用' : 'No matching registry reference'}</span>
        <strong>{measured(cache.unmatched_count, cache.unmatched_bytes)}</strong>
      </div>
    )}
    <Text block size={200} style={{ color: tokens.colorNeutralForeground2 }}>
      {zh ? '修复、更新或卸载软件时可能需要这些 MSI 和 MSP 文件。即使未匹配到引用，也会保留。'
        : 'Repairs, updates and uninstalls may require these MSI and MSP files. Files without matching references are kept too.'}
    </Text>
  </>;
}
