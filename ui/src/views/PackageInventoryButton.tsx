import { useState } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface,
  DialogTitle, MessageBar, MessageBarBody, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import { ShieldLock16Regular } from '@fluentui/react-icons';
import { formatBytes, type Lang, type PackageInventory, type PackageInventoryItem } from '../api';

const useStyles = makeStyles({
  stack: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 12px' },
  entry: {
    display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 0',
    borderTop: '1px solid ' + tokens.colorNeutralStroke2,
    fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
  },
  disclosure: {
    color: tokens.colorBrandForeground1, cursor: 'pointer',
    fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200,
  },
  path: { fontFamily: 'Consolas, monospace', color: tokens.colorNeutralForeground2, userSelect: 'text', marginTop: '4px' },
  muted: { color: tokens.colorNeutralForeground3 },
});

function InventoryEntry({ item, lang }: { item: PackageInventoryItem; lang: Lang }) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const kind = {
    nvidia_driver: zh ? 'NVIDIA 显卡驱动' : 'NVIDIA graphics driver',
    nvidia_app: 'NVIDIA App',
    codex_runtime: zh ? 'Codex 运行时' : 'Codex runtime',
    codex_update: zh ? 'Codex 桌面更新包' : 'Codex desktop update',
    powertoys: 'PowerToys',
  }[item.kind];
  const status = {
    older: zh ? '早于已安装版本' : 'Older than installed',
    current: zh ? '与已安装版本一致' : 'Matches installed',
    newer: zh ? '高于已安装版本' : 'Newer than installed',
    pending: zh ? '更新已暂存' : 'Staged update',
    unknown: zh ? '版本未确认' : 'Version unverified',
  }[item.status];
  const modified = item.modified_unix === null ? null
    : new Date(item.modified_unix * 1000).toLocaleDateString(zh ? 'zh-CN' : 'en-GB');

  return (
    <div role="listitem" className={styles.entry}>
      <div className={styles.line}>
        <Text weight="semibold">{kind}</Text>
        <Badge appearance="tint" color={item.status === 'pending' ? 'warning' : 'subtle'}>{status}</Badge>
        <Text weight="semibold" style={{ marginLeft: 'auto' }}>{formatBytes(item.size_bytes)}</Text>
      </div>
      <div className={styles.line}>
        <Text size={200}>{zh ? '包版本' : 'Package'} {item.package_version ?? '—'}</Text>
        <Text size={200}>{zh ? '已安装' : 'Installed'} {item.installed_version ?? '—'}</Text>
        <Text size={200}>{zh ? `${item.file_count} 个文件` : `${item.file_count} ${item.file_count === 1 ? 'file' : 'files'}`}</Text>
        {modified && <Text size={200}>{zh ? '最近修改' : 'Last modified'} {modified}</Text>}
      </div>
      <details>
        <summary className={styles.disclosure}>{zh ? '查看文件位置' : 'Show file location'}</summary>
        <Text block size={200} className={styles.path}>{item.path}</Text>
      </details>
    </div>
  );
}

export function PackageInventoryList({ lang, inventory }: { lang: Lang; inventory: PackageInventory }) {
  const styles = useStyles();
  const zh = lang === 'zh';
  const count = inventory.items.length;
  const total = formatBytes(inventory.items.reduce((sum, item) => sum + item.size_bytes, 0));
  return (
    <div className={styles.stack}>
      <Text weight="semibold" size={400}>
        {zh ? `已列出 ${count} 项，共 ${total}，不计入可清理空间。`
          : `${count} listed · ${total} excluded from cleanup totals.`}
      </Text>
      <Text size={200} className={styles.muted}>
        {zh ? '版本信息仅供参考。清单中的文件全部保留，即使版本较旧也不会清理。'
          : 'Versions are for reference only. All listed files are kept, including older packages.'}
        {inventory.items.some((item) => item.kind === 'nvidia_driver' || item.kind === 'nvidia_app') &&
          (zh ? 'NVIDIA 项合并统计下载包和对应的解压文件。'
            : ' NVIDIA totals include downloads and their extracted files.')}
      </Text>
      {inventory.partial && (
        <MessageBar intent="warning">
          <MessageBarBody>
            {zh ? '清单不完整，合计仅包含已列出的项目。' : 'This inventory is incomplete. The total covers only the listed items.'}
          </MessageBarBody>
        </MessageBar>
      )}
      {count === 0 ? (
        <Text>{zh ? '本次未列出更新包或运行时。' : 'No updates or runtimes were listed in this scan.'}</Text>
      ) : (
        <div role="list" aria-label={zh ? '更新包与运行时' : 'Updates and runtimes'} className={styles.stack}>
          {[...inventory.items].sort((a, b) => b.size_bytes - a.size_bytes)
            .map((item) => <InventoryEntry key={item.path} item={item} lang={lang} />)}
        </div>
      )}
    </div>
  );
}

export function PackageInventoryButton({ lang, inventory, scanned }: {
  lang: Lang;
  inventory?: PackageInventory;
  scanned: boolean;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const zh = lang === 'zh';
  const title = zh ? '更新包与运行时' : 'Updates and runtimes';
  const readOnly = zh ? '只读' : 'Read-only';
  if (!inventory) {
    return (
      <Text className={styles.muted} size={200}>
        {scanned
          ? (zh ? '本次扫描未返回更新包与运行时清单。' : 'The update and runtime inventory is unavailable.')
          : (zh ? '扫描后可查看“更新包与运行时”只读清单。' : 'Scan to view the read-only inventory of updates and runtimes.')}
      </Text>
    );
  }
  return (
    <>
      <Button icon={<ShieldLock16Regular />} onClick={() => setOpen(true)}>
        {title} ({inventory.items.length}) · {readOnly}
        {inventory.partial && <Badge size="small" color="warning">{zh ? '部分结果' : 'Partial'}</Badge>}
      </Button>
      <Dialog open={open} onOpenChange={(_, data) => setOpen(data.open)}>
        <DialogSurface style={{ maxWidth: 720 }}>
          <DialogBody>
            <DialogTitle>{title} · {readOnly}</DialogTitle>
            <DialogContent>
              <PackageInventoryList lang={lang} inventory={inventory} />
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setOpen(false)}>{zh ? '关闭' : 'Close'}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}
