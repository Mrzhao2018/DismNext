import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Spinner, Text } from '@fluentui/react-components';
import type { Lang, MaintenanceRequest, MaintenanceResults } from './api';
import { createMaintenanceMonitor, type MaintenanceState } from './maintenanceMonitor';

interface JobStatus {
  status: MaintenanceState;
  dismiss: () => void;
  cancel: () => void;
}

interface JobActions {
  active: boolean;
  run: <T extends MaintenanceRequest>(request: T, title: string) => Promise<MaintenanceResults[T['kind']] | undefined>;
}

const MaintenanceContext = createContext<JobActions | null>(null);
const MaintenanceStatusContext = createContext<JobStatus | null>(null);

export function MaintenanceProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<MaintenanceState>({ state: 'checking', reconnecting: false });
  const [monitor] = useState(() => createMaintenanceMonitor(setStatus));
  useEffect(() => monitor.connect(), [monitor]);
  const busy = status.state === 'active' || status.state === 'checking';
  const actions = useMemo(() => ({ active: busy, run: monitor.run }), [busy, monitor]);

  return <MaintenanceContext.Provider value={actions}>
    <MaintenanceStatusContext.Provider value={{ status, dismiss: () => setStatus({ state: 'idle' }), cancel: monitor.cancel }}>
      {children}
    </MaintenanceStatusContext.Provider>
  </MaintenanceContext.Provider>;
}

export function useMaintenance() {
  const context = useContext(MaintenanceContext);
  if (!context) throw new Error('MaintenanceProvider is missing');
  return context;
}

export function MaintenanceStatusBar({ lang }: { lang: Lang }) {
  const context = useContext(MaintenanceStatusContext);
  if (!context) throw new Error('MaintenanceProvider is missing');
  const { status: active, cancel, dismiss } = context;
  const zh = lang === 'zh';
  const reconnecting = zh ? '连接中断，正在重新获取任务状态…' : 'Connection interrupted. Reconnecting to maintenance…';
  if (active.state === 'idle') return null;
  if (active.state === 'checking') return active.reconnecting ? <Text role="status">{reconnecting}</Text> : null;
  if (active.state !== 'active') {
    const status = {
      completed: active.state === 'completed' && active.restart
        ? (zh ? '已完成，建议重启电脑' : 'Completed. Restart recommended.') : (zh ? '已完成' : 'Completed'),
      cancelled: zh ? '已取消，已完成的更改会保留' : 'Cancelled. Changes already applied remain in effect.',
      failed: zh ? '失败' : 'Failed',
      unavailable: zh ? '无法确认维护任务状态' : 'Maintenance status unavailable',
    }[active.state];
    return <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Text role="status" size={200}>{active.title && `${active.title} · `}{status}{'error' in active && ` · ${active.error}`}</Text>
        <Button size="small" onClick={dismiss}>{zh ? '关闭' : 'Dismiss'}</Button>
      </div>
      {active.state === 'completed' && active.output && <details>
        <summary>{zh ? '查看任务输出' : 'View task output'}</summary>
        <pre style={{ whiteSpace: 'pre-wrap', overflow: 'auto', maxHeight: 180 }}>{active.output.replace(/\r(?!\n)/g, '\n')}</pre>
      </details>}
    </div>;
  }

  const percent = active.progress?.percent;
  const status = active.reconnecting ? reconnecting
    : active.cancelling ? (zh ? '正在取消…' : 'Cancelling…') : (zh ? '正在运行…' : 'Running…');
  return <div>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      {percent == null ? <Spinner size="tiny" /> : <progress max={100} value={percent} aria-label={active.title} />}
      <Text role="status" size={200}>{active.title} · {status}{percent != null ? ` ${percent}%` : ''}</Text>
      <Button size="small" disabled={active.cancelling} onClick={cancel}>{zh ? '取消任务' : 'Cancel task'}</Button>
    </div>
    {active.cancelError && <Text role="alert" size={200}>
      {zh ? '未能取消任务' : 'Could not cancel task'} · {active.cancelError}
    </Text>}
    {active.progress?.output && <details>
      <summary>{zh ? '实时输出' : 'Live output'}{active.progress.program ? ` · ${active.progress.program}` : ''}</summary>
      <pre style={{ whiteSpace: 'pre-wrap', overflow: 'auto', maxHeight: 180 }}>{active.progress.output.replace(/\r(?!\n)/g, '\n')}</pre>
    </details>}
  </div>;
}
