import { api, ApiError, type MaintenanceJob, type MaintenanceProgress, type MaintenanceRequest, type MaintenanceResults } from './api';

type Result = MaintenanceResults[keyof MaintenanceResults];

class WorkerFailure extends Error {}

export type MaintenanceState =
  | { state: 'idle' }
  | { state: 'checking'; reconnecting: boolean }
  | { state: 'active'; title: string; progress: MaintenanceProgress | null; cancelling: boolean; reconnecting: boolean; cancelError?: string }
  | { state: 'completed'; title: string; output: string; restart: boolean }
  | { state: 'cancelled'; title: string }
  | { state: 'failed' | 'unavailable'; title: string; error: string };

const storageKey = 'dismnext-maintenance-request';

// Keep only a correlation ID, never a request to replay or a numeric job ID
// that would be ambiguous after a desktop service restart.
function remember(requestId?: string | null) {
  try {
    if (requestId === undefined) return window.sessionStorage.getItem(storageKey);
    if (requestId) window.sessionStorage.setItem(storageKey, requestId);
    else window.sessionStorage.removeItem(storageKey);
  } catch {
    // The live job is discoverable even if session storage is disabled.
  }
  return null;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function transient(error: unknown) {
  return !(error instanceof ApiError) || error.status >= 500
    || [200, 408, 409, 429].includes(error.status);
}

export function createMaintenanceMonitor(publish: (state: MaintenanceState) => void) {
  let current: { cancel: () => void } | null = null;

  async function observe<T extends MaintenanceRequest>(start?: { request: T; title: string }): Promise<MaintenanceResults[T['kind']] | undefined> {
    if (current) throw new Error('Another maintenance task is already running');
    let title = start?.title ?? '';
    let job: MaintenanceJob | null = null;
    let progress: MaintenanceProgress | null = null;
    let cancelling = false;
    let cancelError: string | undefined;
    let reconnecting = false;
    let refresh = false;
    const owner = {
      cancel: () => {
        if (cancelling || !title) return;
        cancelling = true;
        cancelError = undefined;
        update();
        if (job) void sendCancellation(job.id);
      },
    };
    current = owner;

    function update() {
      if (current !== owner) return;
      publish(title ? { state: 'active', title, progress, cancelling, reconnecting, cancelError }
        : { state: 'checking', reconnecting });
    }

    // Retry only reads and cancellation of this specific job. Do not submit a
    // second maintenance action if a response is lost.
    async function retry<R>(operation: () => Promise<R>): Promise<R> {
      for (let delay = 500; current === owner; delay = Math.min(delay * 2, 4000)) {
        try {
          const value = await operation();
          if (current !== owner) break;
          reconnecting = false;
          return value;
        } catch (error) {
          if (!transient(error)) throw error;
          reconnecting = true;
          update();
          await wait(delay);
        }
      }
      throw new Error('Detached');
    }

    // Don't let a slow or disconnected status request block cancellation.
    async function sendCancellation(id: number) {
      try {
        await retry(() => api.cancelMaintenance(id));
      } catch (error) {
        if (current !== owner) return;
        cancelling = false;
        cancelError = String(error);
        update();
      }
    }

    try {
      update();
      const requestId = start ? crypto.randomUUID() : remember();
      if (start && requestId) {
        remember(requestId);
        try {
          const { id } = await api.startMaintenance(start.request, title, requestId);
          job = { id, title, request_id: requestId };
        } catch (error) {
          if (!transient(error)) throw error;
          reconnecting = true;
          update();
          const { active, recent } = await retry(api.getActiveMaintenance);
          job = active?.request_id === requestId ? active : recent.find((j) => j.request_id === requestId) ?? null;
          if (!job) {
            // A concurrent window may own a different task. Don't return its
            // result to this caller or forward a queued cancel to it.
            refresh = !!active;
            throw error;
          }
        }
      } else {
        const { active, recent } = await retry(api.getActiveMaintenance);
        job = active ?? recent.find((j) => j.request_id === requestId) ?? null;
        if (!job) {
          publish({ state: 'idle' });
          return;
        }
      }
      if (current !== owner) return;
      title = job.title;
      remember(job.request_id);
      const { id } = job;
      if (cancelling) void sendCancellation(id);
      while (current === owner) {
        const status = await retry(() => api.getMaintenanceStatus<MaintenanceResults[T['kind']]>(id));
        if (current !== owner) return;
        if (status.state === 'completed') {
          const result: Result = status.result;
          const outcome = 'outcome' in result ? result.outcome : result;
          const restart = ('restart_required' in outcome && outcome.restart_required)
            || ('requires_restart' in outcome && outcome.requires_restart);
          publish({ state: 'completed', title, output: outcome.output, restart });
          return status.result;
        }
        if (status.state === 'cancelled') {
          publish({ state: 'cancelled', title });
          return;
        }
        if (status.state === 'failed') throw new WorkerFailure(status.error);
        progress = status.progress;
        if (status.state === 'cancelling') {
          cancelling = true;
          cancelError = undefined;
        }
        update();
        await wait(400);
      }
    } catch (error) {
      if (current !== owner) return;
      if (error instanceof WorkerFailure) publish({ state: 'failed', title, error: error.message });
      else publish({ state: 'unavailable', title, error: String(error) });
      if (start) throw error;
    } finally {
      if (current === owner) {
        current = null;
        remember(null);
        if (refresh) void observe();
      }
    }
  }

  return {
    connect() {
      void observe();
      // StrictMode can unmount while discovery is in flight. Detaching this
      // observer must never cancel the server job or clear its stored ID.
      return () => { current = null; };
    },
    run: <T extends MaintenanceRequest>(request: T, title: string) => observe({ request, title }),
    cancel: () => current?.cancel(),
  };
}
