import React, { useState } from 'react';
import {
  Badge,
  Button,
  MessageBar,
  MessageBarBody,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { ArrowUndo24Regular, History24Regular } from '@fluentui/react-icons';
import { Lang, OptimizationGroupStatus, RegistrySnapshot, RestorePreview, api, pickText } from '../api';
import { RestoreDialog } from './RestoreDialog';

interface Props {
  lang: Lang;
  snapshots: RegistrySnapshot[];
  onRefresh: () => Promise<void>;
  onGroupsUpdated: (groups: OptimizationGroupStatus[]) => void;
}

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    gap: '12px',
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '12px 16px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  list: {
    flex: 1,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '14px 16px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  recItem: {
    fontFamily: 'Consolas, monospace',
    fontSize: '12px',
    padding: '4px 8px',
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground2,
    overflowWrap: 'anywhere',
  },
});

export const SnapshotView: React.FC<Props> = ({
  lang,
  snapshots,
  onRefresh,
  onGroupsUpdated,
}) => {
  const styles = useStyles();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const [review, setReview] = useState<{ snapshot: RegistrySnapshot; preview: RestorePreview } | null>(null);

  const handlePreview = async (snapshot: RegistrySnapshot) => {
    setBusyId(snapshot.id);
    setMsg(null);
    setErr(null);
    try {
      const preview = await api.previewSnapshot(snapshot.id);
      setReview({ snapshot, preview });
    } catch (e) {
      setReview(null);
      setErr(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleRestore = async (confirmed: boolean) => {
    if (!review || busyId) return;
    const id = review.snapshot.id;
    setBusyId(id);
    setMsg(null);
    setErr(null);
    try {
      const res = await api.restoreSnapshot(id, review.preview.fingerprint, confirmed);
      onGroupsUpdated(res.groups);
      await onRefresh();
      setMsg(
        lang === 'zh'
          ? `已成功回滚快照 ${id}（${pickText(res.restored.item_name, lang)}）`
          : `Successfully restored snapshot ${id}`
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setReview(null);
      setBusyId(null);
    }
  };

  return (
    <div className={styles.root}>
      {msg && (
        <MessageBar intent="success">
          <MessageBarBody>{msg}</MessageBarBody>
        </MessageBar>
      )}
      {err && (
        <MessageBar intent="error">
          <MessageBarBody>{err}</MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.header}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <History24Regular />
          <div>
            <Text size={400} weight="bold" block>
              {lang === 'zh' ? '注册表快照与回滚' : 'Registry Snapshots & Rollback'}
            </Text>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              {lang === 'zh'
                ? '回滚前请核对原值、优化后的值和当前值。检测到后续修改时，将暂停整份快照的回滚。'
                : 'Review original, applied and current values. A conflict blocks the entire snapshot.'}
            </Text>
          </div>
        </div>
        <Button disabled={busyId !== null} onClick={() => onRefresh()}>
          {lang === 'zh' ? '刷新快照列表' : 'Refresh'}
        </Button>
      </div>

      <div className={styles.list}>
        {snapshots.length === 0 ? (
          <div className={styles.card}>
            <Text style={{ color: tokens.colorNeutralForeground3 }}>
              {lang === 'zh'
                ? '尚无修改记录。在“系统优化”中切换任意开关后，此处会自动生成回滚快照。'
                : 'No snapshots recorded yet. Modify any optimization setting to create one.'}
            </Text>
          </div>
        ) : (
          snapshots.map((s) => (
            <div key={s.id} className={styles.card}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Text size={400} weight="bold">
                    {pickText(s.item_name, lang)}
                  </Text>
                  <Badge appearance="tint" color="informative">
                    {s.scope}
                  </Badge>
                  <Badge appearance="outline">{s.action_summary}</Badge>
                  {s.restored && (
                    <Badge appearance="filled" color="success">
                      {lang === 'zh' ? '已回滚' : 'Restored'}
                    </Badge>
                  )}
                </div>
                <Button
                  appearance="primary"
                  icon={<ArrowUndo24Regular />}
                  disabled={busyId !== null}
                  onClick={() => void handlePreview(s)}
                >
                  {busyId === s.id
                    ? lang === 'zh'
                      ? '处理中…'
                      : 'Working…'
                    : lang === 'zh'
                    ? '预览回滚'
                    : 'Preview rollback'}
                </Button>
              </div>
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                {s.id} · {s.created_at} · {s.records.filter((rec) => rec.kind !== 'ShellRefresh').length}{' '}
                {lang === 'zh' ? '条键值记录' : 'registry records'}
              </Text>
              {s.records.filter((rec) => rec.kind !== 'ShellRefresh').slice(0, 6).map((rec, idx) => (
                <div key={idx} className={styles.recItem}>
                  [{rec.kind}] {rec.key}
                  {rec.value_name !== undefined ? ` -> "${rec.value_name || '(Default)'}"` : ''}
                </div>
              ))}
            </div>
          ))
        )}
      </div>
      {review && (
        <RestoreDialog
          lang={lang}
          snapshot={review.snapshot}
          preview={review.preview}
          busy={busyId !== null}
          onClose={() => setReview(null)}
          onRefresh={() => void handlePreview(review.snapshot)}
          onRestore={(confirmed) => void handleRestore(confirmed)}
        />
      )}
    </div>
  );
};
