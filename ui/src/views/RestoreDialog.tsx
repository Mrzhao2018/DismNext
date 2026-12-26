import { useState } from 'react';
import {
  Badge, Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface,
  DialogTitle, MessageBar, MessageBarBody, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import { Lang, RegistrySnapshot, RestorePreview, pickText } from '../api';
import { describeState, reviewSummary } from '../snapshotReview';

interface Props {
  lang: Lang;
  snapshot: RegistrySnapshot;
  preview: RestorePreview;
  busy: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onRestore: (confirmed: boolean) => void;
}

const useStyles = makeStyles({
  entry: {
    padding: '12px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground2,
    overflowWrap: 'anywhere',
  },
  heading: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  comparison: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: '10px',
    marginTop: '8px',
    '@media (max-width: 600px)': { gridTemplateColumns: '1fr' },
  },
});

export function RestoreDialog({ lang, snapshot, preview, busy, onClose, onRefresh, onRestore }: Props) {
  const styles = useStyles();
  const [confirmed, setConfirmed] = useState(false);
  const zh = lang === 'zh';
  const summary = reviewSummary(preview.entries, confirmed);
  const statusLabels = {
    ready: zh ? '可回滚' : 'Ready',
    unchanged: zh ? '已是原值' : 'Already original',
    conflict: zh ? '存在后续修改' : 'Conflict',
    unverified: zh ? '缺少修改后记录' : 'Unverified',
  };
  const columns = [
    ['previous', zh ? '原值（回滚目标）' : 'Original (target)'],
    ['applied', zh ? '优化后' : 'Applied'],
    ['current', zh ? '当前' : 'Current'],
  ] as const;
  const colors = { conflict: 'danger', unverified: 'warning', ready: 'brand', unchanged: 'subtle' } as const;

  return (
    <Dialog open onOpenChange={(_, data) => { if (!data.open && !busy) onClose(); }}>
      <DialogSurface style={{ maxWidth: 820 }}>
        <DialogBody>
          <DialogTitle>{zh ? '核对注册表变更' : 'Review registry changes'}</DialogTitle>
          <DialogContent>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <Text weight="semibold">
                {pickText(snapshot.item_name, lang)} · {snapshot.created_at}
              </Text>
              {summary.conflict > 0 ? (
                <MessageBar intent="error">
                  <MessageBarBody>{zh
                    ? `有 ${summary.conflict} 项在优化后又发生了变化。为保护后续修改，整份快照都不会回滚。`
                    : `${summary.conflict} conflicts. To preserve later edits, this snapshot cannot be restored.`}
                  </MessageBarBody>
                </MessageBar>
              ) : (
                <Text>{zh
                  ? `将恢复 ${summary.changes} 项，跳过 ${summary.unchanged} 项已是原值的记录。`
                  : `${summary.changes} to restore, ${summary.unchanged} already in the original state.`}
                </Text>
              )}
              {summary.unverified > 0 && !summary.conflict && (
                <MessageBar intent="warning">
                  <MessageBarBody>
                    <Checkbox checked={confirmed} disabled={busy}
                      onChange={(_, data) => setConfirmed(data.checked === true)}
                      label={zh
                        ? `有 ${summary.unverified} 项缺少优化后记录，无法判断是否有后续修改。我已核对并同意用原值覆盖当前状态。`
                        : `${summary.unverified} entries have no post-write record. I reviewed them and accept that restoring may overwrite later changes.`}
                    />
                  </MessageBarBody>
                </MessageBar>
              )}
              {preview.entries.map((entry, index) => (
                <div key={index} className={styles.entry}>
                  <div className={styles.heading}>
                    <Badge color={colors[entry.status]} appearance="tint">{statusLabels[entry.status]}</Badge>
                    {entry.sam === 256 && <Text size={200}>64-bit</Text>}
                    {entry.sam === 512 && <Text size={200}>32-bit</Text>}
                    <Text size={200} style={{ fontFamily: 'Consolas, monospace' }}>
                      {entry.key}{entry.value_name !== null && ` → ${entry.value_name || (zh ? '（默认）' : '(Default)')}`}
                    </Text>
                  </div>
                  <div className={styles.comparison}>
                    {columns.map(([field, label]) => (
                      <div key={field}>
                        <Text block size={200} style={{ color: tokens.colorNeutralForeground3 }}>{label}</Text>
                        <Text block weight="semibold">{describeState(entry[field], lang)}</Text>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={onClose}>{zh ? '关闭' : 'Close'}</Button>
            <Button disabled={busy} onClick={() => { setConfirmed(false); onRefresh(); }}>
              {zh ? '重新核对' : 'Review again'}
            </Button>
            <Button appearance="primary" disabled={busy || !summary.canRestore} onClick={() => onRestore(confirmed)}>
              {zh ? '确认回滚' : 'Confirm rollback'}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
