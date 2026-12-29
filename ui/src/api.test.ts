import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sessionKey = 'dismnext-session-token';
const token = 'a'.repeat(64);

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

function mockSession(hash: string, remembered = '') {
  const storage = new Map(remembered ? [[sessionKey, remembered]] : []);
  const replaceState = vi.fn();
  const fetch = vi.fn();
  vi.stubGlobal('window', {
    location: { hash, pathname: '/', search: '' },
    history: { replaceState },
    sessionStorage: {
      getItem: storage.get.bind(storage),
      setItem: storage.set.bind(storage),
      removeItem: storage.delete.bind(storage),
    },
  });
  vi.stubGlobal('fetch', fetch);
  return { fetch, storage };
}

describe('desktop API session', () => {
  it('requests advice for one selected path with cancellation and no path in the URL', async () => {
    const { fetch } = mockSession('', 'native-webview');
    fetch.mockResolvedValueOnce(Response.json({ kind: 'unknown' }));
    const { api } = await import('./api');
    const signal = new AbortController().signal;
    const path = 'C:\\Users\\Example\\document.txt';
    expect(await api.getDiskAdvice(path, signal)).toEqual({ kind: 'unknown' });
    expect(fetch).toHaveBeenCalledWith('/api/diskmap/advice', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ path }), signal,
    }));
  });

  it('lets the native confirmation finish without changing the timeout for status checks', async () => {
    const { fetch } = mockSession('', 'native-webview');
    fetch.mockImplementation(() => Promise.resolve(Response.json({})));
    const { api } = await import('./api');
    await api.startMaintenance({ kind: 'feature', name: 'Sandbox', enabled: true }, 'Test', 'req');
    await api.getActiveMaintenance();
    expect(fetch.mock.calls[0][1].signal).toBeUndefined();
    expect(fetch.mock.calls[0][1].headers['X-DismNext-Token']).toBe('native-webview');
    expect(fetch.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('shares the launch exchange and retries after a transient failure', async () => {
    const { fetch, storage } = mockSession('#launch=one-time');
    fetch.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ token }))
      .mockImplementation(() => Promise.resolve(Response.json({})));
    const { api } = await import('./api');
    await expect(api.getSysInfo()).rejects.toThrow('offline');

    await Promise.all([api.getSysInfo(), api.getSysInfo()]);
    expect(fetch.mock.calls.filter(([path]) => path === '/api/session')).toHaveLength(2);
    expect(fetch).toHaveBeenLastCalledWith('/api/sysinfo', expect.objectContaining({
      headers: expect.objectContaining({ 'X-DismNext-Token': token }),
    }));
    expect(storage.get(sessionKey)).toBe(token);
  });

  it('clears a rejected session and tells the user how to reconnect', async () => {
    const { fetch, storage } = mockSession('', token);
    fetch.mockResolvedValueOnce(Response.json({
      error: 'Missing or invalid DismNext session token',
    }, { status: 403 }));
    const { api } = await import('./api');
    await expect(api.getSysInfo()).rejects.toThrow('Reopen the window');
    expect(storage.has(sessionKey)).toBe(false);
    await expect(api.getSysInfo()).rejects.toThrow('Reopen the window');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends the apps scope through scanning, simulation and review and only the plan ID for confirmation', async () => {
    const { fetch } = mockSession('', token);
    fetch.mockImplementation(() => Promise.resolve(Response.json({})));
    const { api } = await import('./api');
    const ids = ['cache', 'installer'];
    await api.startScan({ kind: 'cleanup_rules', scope: 'apps' });
    await api.simulateCleanup(ids, 'apps');
    await api.reviewCleanup(ids, 'apps');
    await api.confirmCleanup('reviewed-apps');
    await api.confirmCleanup('reviewed-archive', true);
    expect(fetch.mock.calls.map(([path, options]) => [path, JSON.parse(options.body)])).toEqual([
      ['/api/scans/start', { kind: 'cleanup_rules', scope: 'apps' }],
      ['/api/cleanup/execute', { rule_ids: ids, dry_run: true, scope: 'apps' }],
      ['/api/cleanup/review', { rule_ids: ids, scope: 'apps' }],
      ['/api/cleanup/confirm', { plan_id: 'reviewed-apps' }],
      ['/api/cleanup/confirm', { plan_id: 'reviewed-archive', acknowledge_archive_loss: true }],
    ]);
  });

  it('requests cleanup history without a filter and sends only explicit mutations', async () => {
    const { fetch } = mockSession('', token);
    fetch.mockImplementation(() => Promise.resolve(Response.json({})));
    const { api } = await import('./api');
    await api.getCleanupHistory();
    await api.setCleanupHistoryEnabled(false);
    await api.deleteCleanupHistory('a'.repeat(32));
    await api.clearCleanupHistory();
    expect(fetch.mock.calls[0][0]).toBe('/api/cleanup/history');
    expect(fetch.mock.calls.slice(1).map(([path, options]) => [path, options.method, JSON.parse(options.body)])).toEqual([
      ['/api/cleanup/history/settings', 'POST', { enabled: false }],
      ['/api/cleanup/history/delete', 'POST', { id: 'a'.repeat(32) }],
      ['/api/cleanup/history/clear', 'POST', { confirm: true }],
    ]);
  });

  it('only offers history recovery for a complete damage fingerprint and sends it back on reset', async () => {
    const { fetch } = mockSession('', token);
    const { api, CleanupHistoryDamage } = await import('./api');
    const fingerprint = 'e'.repeat(64);
    for (const [status, value] of [[403, fingerprint], [500, fingerprint], [422, 'bad']] as const) {
      fetch.mockResolvedValueOnce(Response.json({ error: 'read failed', history_recovery: value }, { status }));
      await expect(api.getCleanupHistory()).rejects.not.toBeInstanceOf(CleanupHistoryDamage);
    }
    fetch.mockResolvedValueOnce(Response.json({ error: 'damaged', history_recovery: fingerprint }, { status: 422 }));
    await expect(api.getCleanupHistory()).rejects.toMatchObject({ status: 422, fingerprint });
    expect(fetch).toHaveBeenCalledTimes(4);
    fetch.mockResolvedValueOnce(Response.json({ enabled: false, records: [], samples: [], growth: [] }));
    await api.resetDamagedCleanupHistory(fingerprint);
    expect(fetch).toHaveBeenLastCalledWith('/api/cleanup/history/reset', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ confirm: true, fingerprint }),
    }));
  });

  it('requests the read-only component inventory and a fresh desktop list without an uninstall payload', async () => {
    const { fetch } = mockSession('', token);
    fetch.mockImplementation(() => Promise.resolve(Response.json({})));
    const { api } = await import('./api');
    await api.startScan({ kind: 'developer_components' });
    await api.getWin32Apps();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/api/scans/start', '/api/uninstaller/list']);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ kind: 'developer_components' });
    expect(fetch.mock.calls[1][1].cache).toBe('no-store');
    expect(fetch.mock.calls[1][1].body).toBeUndefined();
  });

  it('sends package names only for a hinted WindowsApps scan and reloads the picker separately', async () => {
    const { fetch } = mockSession('', token);
    fetch.mockImplementation(() => Promise.resolve(Response.json({})));
    const { api } = await import('./api');
    const names = ['Contoso.Tools_1.2.3.4_x64__123456789abcd'];
    await api.startScan({ kind: 'windows_apps' });
    await api.startScan({ kind: 'windows_apps', package_hints: names });
    await api.getAppxPackages();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/api/scans/start', '/api/scans/start', '/api/appx/list']);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ kind: 'windows_apps' });
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ kind: 'windows_apps', package_hints: names });
    expect(fetch.mock.calls[2][1].cache).toBe('no-store');
    await api.startScan({ kind: 'app_space', package_hints: names });
    expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({ kind: 'app_space', package_hints: names });
  });
});
