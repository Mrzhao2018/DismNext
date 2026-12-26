import React, { useState } from 'react';
import {
  Badge,
  Input,
  Spinner,
  Button,
  MessageBar,
  MessageBarBody,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { ArrowClockwiseRegular, ArrowUndoRegular, HistoryRegular, SearchRegular, SettingsRegular } from '@fluentui/react-icons';
import { Lang, OptimizationGroupStatus, RegistrySnapshot, RestorePreview, api, pickText } from '../api';
import { RestoreDialog } from './RestoreDialog';

interface Props {
  lang: Lang;
  snapshots: RegistrySnapshot[];
  onOpenOptimizer: () => void;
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
  row: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
  },
  controls: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  list: {
    flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px',
  },
  card: {
    display: 'flex', flexDirection: 'column', gap: '12px', padding: '18px 20px',
    borderRadius: tokens.borderRadiusXLarge, backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`, overflowWrap: 'anywhere',
  },
  empty: {
    flexGrow: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    textAlign: 'center', gap: '16px', padding: '36px 24px', borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  symbol: {
    display: 'grid', placeItems: 'center', width: '60px', height: '60px',
    borderRadius: tokens.borderRadiusXLarge, backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1, fontSize: '30px',
  },
  muted: { color: tokens.colorNeutralForeground2, maxWidth: '32em', textAlign: 'center', textWrap: 'balance' },
  details: {
    color: tokens.colorNeutralForeground2, fontSize: tokens.fontSizeBase200,
    '& summary': { cursor: 'pointer', color: tokens.colorBrandForeground1 },
  },
  recItem: {
    fontFamily: tokens.fontFamilyMonospace, padding: '8px 12px', marginTop: '6px',
    borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2,
  },
});

export const SnapshotView: React.FC<Props> = ({
  lang,
  snapshots,
  onOpenOptimizer,
  onRefresh,
  onGroupsUpdated,
}) => {
  const styles = useStyles();
  const zh = lang === 'zh';
  const [query, setQuery] = useState('');
  const [activeOnly, setActiveOnly] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const needle = query.trim().toLowerCase();
  const matches = snapshots.filter((s) => (!activeOnly || !s.restored) && (
    !needle || [s.id, s.scope, s.created_at, pickText(s.item_name, lang), s.action_summary]
      .some((text) => text.toLowerCase().includes(needle))
    || s.records.some((r) => r.kind !== 'ShellRefresh' && [r.key, r.value_name].some((text) => text?.toLowerCase().includes(needle)))
  ));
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

      <div className={styles.row}>
        <Text size={400} weight="semibold">
          {zh ? '注册表快照' : 'Registry snapshots'} · {snapshots.length}
        </Text>
        <div className={styles.controls}>
          {!!snapshots.length && <>
            <Input value={query} onChange={(_, data) => setQuery(data.value)} contentBefore={<SearchRegular />}
              aria-label={zh ? '搜索快照' : 'Search snapshots'} placeholder={zh ? '名称、日期或注册表路径' : 'Name, date or key'} />
            <Button aria-pressed={activeOnly} appearance={activeOnly ? 'primary' : 'secondary'}
              onClick={() => setActiveOnly(!activeOnly)}>{zh ? '仅未回滚' : 'Not restored'}</Button>
          </>}
          <Button disabled={busyId !== null || refreshing} icon={refreshing ? <Spinner size="tiny" /> : <ArrowClockwiseRegular />}
            onClick={async () => {
              setRefreshing(true);
              try { await onRefresh(); } finally { setRefreshing(false); }
            }}>{zh ? '刷新' : 'Refresh'}</Button>
        </div>
      </div>
      {!!snapshots.length && <Text style={{ color: tokens.colorNeutralForeground2 }}>
        {zh ? '回滚前请核对原值、优化后的值和当前值。若有后续修改，整份快照将暂停回滚。'
          : 'Compare the original, applied and current values. A conflict blocks the entire snapshot.'}
      </Text>}
      <div className={styles.list}>
        {!snapshots.length ? (
          <div className={styles.empty}>
            <span className={styles.symbol}><HistoryRegular /></span>
            <Text size={500} weight="semibold">{zh ? '暂无快照' : 'No snapshots yet'}</Text>
            <Text className={styles.muted}>{zh
              ? '在系统优化中修改支持回滚的注册表设置时，原值会自动保存在这里。回滚前可以逐项对比变化。'
              : 'When you change a supported registry setting in Optimization, its original value is saved here for review and rollback.'}</Text>
            <Button appearance="primary" icon={<SettingsRegular />} onClick={onOpenOptimizer}>
              {zh ? '查看系统优化' : 'Open Optimization'}
            </Button>
          </div>
        ) : !matches.length ? (
          <div className={styles.empty}>
            <Text size={400}>{zh ? '没有匹配的快照' : 'No matching snapshots'}</Text>
            <Button onClick={() => { setActiveOnly(false); setQuery(''); }}>{zh ? '清除筛选' : 'Clear filters'}</Button>
          </div>
        ) : matches.map((s) => {
          const records = s.records.filter((rec) => rec.kind !== 'ShellRefresh');
          return <article key={s.id} className={styles.card}>
            <div className={styles.row}>
              <div className={styles.controls}>
                <Text size={400} weight="semibold">{pickText(s.item_name, lang)}</Text>
                <Badge appearance="tint" color="informative">{s.scope}</Badge>
                {s.restored && <Badge appearance="tint" color="success">{zh ? '已回滚' : 'Restored'}</Badge>}
              </div>
              <Button icon={<ArrowUndoRegular />} disabled={busyId !== null || refreshing}
                onClick={() => void handlePreview(s)}>
                {busyId === s.id ? zh ? '处理中…' : 'Working…' : zh ? '预览回滚' : 'Preview rollback'}
              </Button>
            </div>
            <Text>{s.created_at} · {s.action_summary}</Text>
            <details className={styles.details}>
              <summary>{zh ? '查看记录' : 'View records'} ({records.length})</summary>
              <div className={styles.recItem}>ID · {s.id}</div>
              {records.map((rec, i) => <div key={i} className={styles.recItem}>
                [{rec.kind}] {rec.key}
                {rec.value_name !== undefined ? ' → ' + (rec.value_name || (zh ? '（默认）' : '(Default)')) : ''}
              </div>)}
            </details>
          </article>;
        })}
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
