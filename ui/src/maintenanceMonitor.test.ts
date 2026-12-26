import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import { createMaintenanceMonitor, type MaintenanceState } from './maintenanceMonitor';

const job = { id: 7, title: 'DISM /CheckHealth', request_id: 'this-request' };
const request = { kind: 'rescue', action_id: 'dism_check_health' } as const;
const progress = { program: 'DISM', percent: 58, output: 'Checking…' };
const result = { action_id: request.action_id, success: true, requires_restart: true, output: 'Done' };

beforeEach(() => {
  vi.useFakeTimers();
  const session = new Map<string, string>();
  vi.stubGlobal('window', { sessionStorage: {
    getItem: session.get.bind(session), setItem: session.set.bind(session), removeItem: session.delete.bind(session),
  } });
  vi.stubGlobal('crypto', { randomUUID: () => job.request_id });
  vi.spyOn(api, 'getActiveMaintenance').mockResolvedValue({ active: job, recent: [] });
  vi.spyOn(api, 'startMaintenance').mockResolvedValue({ id: job.id });
  vi.spyOn(api, 'getMaintenanceStatus').mockResolvedValue({ state: 'running', progress });
  vi.spyOn(api, 'cancelMaintenance').mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function harness() {
  const states: MaintenanceState[] = [];
  const monitor = createMaintenanceMonitor((state) => states.push(state));
  return { ...monitor, states, latest: () => states[states.length - 1] };
}

it('reattaches only once across StrictMode setup, cleanup and setup, then cancels the live job', async () => {
  const monitor = harness();
  monitor.connect()();
  const detach = monitor.connect();
  await vi.advanceTimersByTimeAsync(0);
  expect(monitor.latest()).toMatchObject({ state: 'active', title: job.title, progress });
  expect(api.getMaintenanceStatus).toHaveBeenCalledTimes(1);
  await expect(monitor.run(request, job.title)).rejects.toThrow('already running');
  expect(api.startMaintenance).not.toHaveBeenCalled();
  expect(api.cancelMaintenance).not.toHaveBeenCalled();
  monitor.cancel();
  vi.mocked(api.getMaintenanceStatus).mockResolvedValueOnce({ state: 'cancelled' });
  await vi.advanceTimersByTimeAsync(400);
  expect(api.cancelMaintenance).toHaveBeenCalledWith(job.id);
  expect(monitor.latest()).toEqual({ state: 'cancelled', title: job.title });
  detach();
});

it('keeps progress and resumes the same poll on network and server errors without replay', async () => {
  const monitor = harness();
  vi.mocked(api.getMaintenanceStatus)
    .mockResolvedValueOnce({ state: 'running', progress })
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockRejectedValueOnce(new ApiError('busy', 503))
    .mockResolvedValueOnce({ state: 'completed', result });
  const execution = monitor.run(request, job.title);
  await vi.advanceTimersByTimeAsync(400);
  expect(monitor.latest()).toMatchObject({ state: 'active', progress, reconnecting: true });
  await vi.advanceTimersByTimeAsync(1500);
  await expect(execution).resolves.toEqual(result);
  expect(monitor.latest()).toMatchObject({ state: 'completed', output: 'Done', restart: true });
  expect(api.startMaintenance).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.getMaintenanceStatus).mock.calls).toEqual([[7], [7], [7], [7]]);
  expect(monitor.states.some((s) => s.state === 'failed')).toBe(false);
});

it('can cancel even while status polling is offline and retry the same cancellation', async () => {
  const monitor = harness();
  vi.mocked(api.getMaintenanceStatus)
    .mockResolvedValueOnce({ state: 'running', progress })
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce({ state: 'cancelling', progress })
    .mockResolvedValueOnce({ state: 'cancelled' });
  vi.mocked(api.cancelMaintenance).mockRejectedValueOnce(new ApiError('busy', 503));
  monitor.connect();
  await vi.advanceTimersByTimeAsync(400);
  monitor.cancel();
  expect(api.cancelMaintenance).toHaveBeenCalledExactlyOnceWith(job.id);
  await vi.advanceTimersByTimeAsync(900);
  expect(vi.mocked(api.cancelMaintenance).mock.calls).toEqual([[7], [7]]);
  expect(monitor.latest()).toMatchObject({ state: 'cancelled' });
});

it('recovers a job that finished during a reload and ignores unrelated or already seen results', async () => {
  const oldPage = harness();
  const detach = oldPage.connect();
  await vi.advanceTimersByTimeAsync(0);
  detach();
  vi.mocked(api.getActiveMaintenance).mockResolvedValue({
    active: null, recent: [{ ...job, request_id: 'not-ours', id: 8 }, job],
  });
  vi.mocked(api.getMaintenanceStatus).mockResolvedValue({ state: 'failed', error: 'Operation failed' });
  const newPage = harness();
  newPage.connect();
  await vi.advanceTimersByTimeAsync(400);
  expect(api.getMaintenanceStatus).toHaveBeenLastCalledWith(job.id);
  expect(newPage.latest()).toMatchObject({ state: 'failed', title: job.title, error: 'Operation failed' });
  newPage.connect();
  await vi.advanceTimersByTimeAsync(0);
  expect(newPage.latest()).toEqual({ state: 'idle' });
  expect(api.getMaintenanceStatus).toHaveBeenCalledTimes(2);
});

it('matches a lost start response to the client request ID and never starts it twice', async () => {
  vi.mocked(api.startMaintenance).mockRejectedValueOnce(new TypeError('response lost'));
  vi.mocked(api.getMaintenanceStatus).mockResolvedValue({ state: 'completed', result });
  await expect(harness().run(request, job.title)).resolves.toEqual(result);
  expect(api.startMaintenance).toHaveBeenCalledExactlyOnceWith(request, job.title, job.request_id);
  expect(api.getMaintenanceStatus).toHaveBeenCalledWith(job.id);
});

it('does not forward a queued cancel to another window after a competing start', async () => {
  vi.mocked(api.startMaintenance).mockRejectedValueOnce(new ApiError('already running', 409));
  vi.mocked(api.getActiveMaintenance).mockResolvedValue({
    active: { ...job, request_id: 'theirs', title: 'SFC' }, recent: [],
  });
  const monitor = harness();
  const execution = monitor.run(request, job.title);
  monitor.cancel();
  await expect(execution).rejects.toThrow('already running');
  await vi.advanceTimersByTimeAsync(0);
  expect(monitor.latest()).toMatchObject({ state: 'active', title: 'SFC', cancelling: false });
  expect(api.cancelMaintenance).not.toHaveBeenCalled();
});

it('stops retrying an expired session without claiming the task failed', async () => {
  vi.mocked(api.getMaintenanceStatus).mockRejectedValue(new ApiError('expired', 403));
  const monitor = harness();
  monitor.connect();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(api.getMaintenanceStatus).toHaveBeenCalledTimes(1);
  expect(monitor.latest()).toMatchObject({ state: 'unavailable', title: job.title });
});
