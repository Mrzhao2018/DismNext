import { lazy, Suspense, useEffect, useState } from 'react';
import { Button, Spinner } from '@fluentui/react-components';
import { ChevronRightRegular, HistoryRegular } from '@fluentui/react-icons';
import { api, formatBytes, pickText, type CleanupHistory, type Lang } from '../api';
import { cleanupDelta, summarizeCleanupHistory } from '../cleanupHistory';

const HistoryDialog = lazy(() => import('./CleanupHistoryDialog').then(({ CleanupHistoryDialog }) =>
  ({ default: CleanupHistoryDialog })));

export function RecentCleanup({ lang, scanning }: { lang: Lang; scanning: boolean }) {
  const zh = lang === 'zh';
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<CleanupHistory | null>();
  useEffect(() => {
    if (open || scanning) return;
    let generation = 0;
    const load = () => {
      const ticket = ++generation;
      api.getCleanupHistory().then(
        (value) => { if (ticket === generation) setHistory(value); },
        () => { if (ticket === generation) setHistory(null); },
      );
    };
    load();
    window.addEventListener('focus', load);
    return () => { generation++; window.removeEventListener('focus', load); };
  }, [open, scanning]);

  const summary = history && summarizeCleanupHistory(history, 30);
  const t = summary?.totals;
  const top = summary?.growth[0];
  const hint = history === undefined ? (zh ? '正在读取记录…' : 'Loading history…')
    : history === null ? (zh ? '暂时无法读取记录' : 'History unavailable')
    : !history.enabled ? (zh ? '已暂停记录，可在历史中重新开启' : 'Recording paused. Open history to resume.')
    : (zh ? '确认清理后，可在这里查看处理量和系统盘空间变化。' : 'See processed files and disk changes after a confirmed cleanup.');

  return (
    <section className="overview-surface recent-cleanup" aria-label={zh ? '近期清理' : 'Recent cleanups'}>
      <div><HistoryRegular /><h2>{zh ? '近 30 天' : 'Last 30 days'}</h2></div>
      {history?.enabled && t && t.count > 0 ? <>
        <div><span>{zh ? '清理次数' : 'Cleanups'}</span><strong>{t.count.toLocaleString()}</strong></div>
        <div><span>{zh ? '已处理大小' : 'Size processed'}</span><strong>{formatBytes(t.deletedBytes)}</strong></div>
        <div><span>{zh ? '系统盘可用空间净变化' : 'Net free space change'}</span><strong>{cleanupDelta(t.diskDelta)}</strong></div>
        {top && <div><span>{zh ? '再增长最多' : 'Most regrowth'}</span>
          <strong>{pickText(top.name, lang)} {cleanupDelta(top.delta)}</strong></div>}
      </> : <p>{hint}</p>}
      <Button appearance="subtle" icon={<ChevronRightRegular />} iconPosition="after" onClick={() => setOpen(true)}>
        {zh ? '查看历史' : 'View history'}
      </Button>
      {open && <Suspense fallback={<Spinner size="tiny" />}>
        <HistoryDialog lang={lang} open onClose={() => setOpen(false)} onChange={setHistory} />
      </Suspense>}
    </section>
  );
}
