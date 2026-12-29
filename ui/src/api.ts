export type Lang = 'zh' | 'en';

export interface LocalizedText {
  zh: string;
  en: string;
}

export interface DiskStats {
  root: string;
  total_bytes: number;
  free_bytes: number;
  used_bytes: number;
}

export interface SystemInfo {
  product_name: string;
  display_version: string;
  major: number;
  minor: number;
  build: number;
  ubr: number;
  version_string: string;
  arch: string;
  arch_code: number;
  is_admin: boolean;
  system_drive: string;
  system_disk: DiskStats;
  fixed_drives: string[];
}

export interface SysInfoPayload {
  system: SystemInfo;
  catalog: {
    base_version: string;
    cleanup_rules_total: number;
    optimization_groups_total: number;
    optimization_items_total: number;
  };
}

export type FileStatus = 'Ready' | 'Locked' | 'Protected';

export interface LockingProcessInfo {
  pid: number;
  process_start_time: string;
  app_name: string;
  service_name: string | null;
  app_type: string;
  is_critical: boolean;
}

export interface PreviewFile {
  path: string;
  size_bytes: number;
  status: FileStatus;
  reason: string | null;
  locking_processes?: LockingProcessInfo[];
}

export interface CleanupScanResult {
  matched_bytes?: number | null;
  id: string;
  name: LocalizedText;
  group: LocalizedText;
  description: LocalizedText;
  warning: LocalizedText | null;
  level: number;
  source: string;
  applicable: boolean;
  is_system_task: boolean;
  system_task_proc: string | null;
  system_task_hint: LocalizedText | null;
  cleanable_bytes: number;
  cleanable_count: number;
  skipped_locked_bytes: number;
  skipped_locked_count: number;
  skipped_protected_bytes: number;
  skipped_protected_count: number;
  preview_files: PreviewFile[];
}

export type CleanupScope = 'all' | 'developer' | 'apps';

export interface PackageInventoryItem {
  kind: 'nvidia_driver' | 'nvidia_app' | 'codex_runtime' | 'codex_update' | 'powertoys';
  path: string;
  size_bytes: number;
  file_count: number;
  package_version: string | null;
  installed_version: string | null;
  status: 'older' | 'current' | 'newer' | 'pending' | 'unknown';
  modified_unix: number | null;
}

export interface PackageInventory {
  items: PackageInventoryItem[];
  partial: boolean;
}

export interface CleanupRuleEntry {
  scanned: boolean;
  rule: CleanupScanResult;
}

export interface CleanupScanSummary {
  cleanable_bytes: number;
  overlaps: { rule_ids: string[]; cleanable_bytes: number }[];
}

export interface CleanupRulesPayload {
  items: CleanupRuleEntry[];
  summary: CleanupScanSummary | null;
  inventory?: PackageInventory;
}

export interface CleanupScanPayload {
  items: CleanupScanResult[];
  summary: CleanupScanSummary;
  inventory?: PackageInventory;
}

export interface CleanupTargetTotals {
  bytes: number;
  count: number;
}

export interface RuleCleanOutcome {
  id: string;
  name: LocalizedText;
  description: LocalizedText | null;
  warning: LocalizedText | null;
  level: number | null;
  dry_run: boolean;
  deleted_bytes: number;
  deleted_files: number;
  actions: {
    permanent_delete: CleanupTargetTotals;
    recycle: CleanupTargetTotals;
    remove_driver: CleanupTargetTotals;
  };
  skipped_locked_files: number;
  skipped_protected_files: number;
  failed_files: number;
  errors: string[];
  review?: {
    directories: number;
    skipped_changed: number;
    skipped_missing: number;
  };
}

export interface CleanupExecutionReport {
  history_saved?: boolean;
  dry_run: boolean;
  total_deleted_bytes: number;
  total_deleted_files: number;
  total_skipped_files: number;
  outcomes: RuleCleanOutcome[];
}

export interface CleanupHistoryRule {
  id: string | null;
  name: LocalizedText;
  estimated_bytes: number;
  deleted_bytes: number;
  deleted_files: number;
  directories?: number;
  skipped_files: number;
  failed_files: number;
  actions: RuleCleanOutcome['actions'];
}
export interface CleanupHistoryRecord {
  id: string;
  recorded_at: string;
  is_admin: boolean;
  estimated_bytes: number;
  deleted_bytes: number;
  deleted_files: number;
  skipped_files: number;
  failed_files: number;
  rules: CleanupHistoryRule[];
  disk: { root: string; before_bytes: number; after_bytes: number; delta_bytes: number } | null;
}
export interface CleanupHistorySample {
  recorded_at: string;
  root: string;
  free_bytes: number;
}
export interface CacheGrowth {
  baseline_cleanable_bytes?: number | null;
  latest_cleanable_bytes?: number | null;
  id: string;
  name: LocalizedText;
  is_admin: boolean;
  cleaned_at: string;
  baseline_at: string;
  baseline_bytes: number;
  latest_at: string;
  latest_bytes: number;
}
export interface CleanupHistory {
  enabled: boolean;
  records: CleanupHistoryRecord[];
  samples: CleanupHistorySample[];
  growth: CacheGrowth[];
}

export interface CleanupReview {
  requires_archive_ack?: boolean;
  plan_id: string | null;
  report: CleanupExecutionReport;
}

export type ScopeName = 'current' | 'default' | 'system';

export interface ScopeCheckBoxStatus {
  kind: 'checkbox';
  enabled: boolean;
  true_warning: LocalizedText | null;
  false_warning: LocalizedText | null;
}

export interface DropdownOptionStatus {
  index: number;
  name: LocalizedText;
  warning: LocalizedText | null;
}

export interface ScopeComboStatus {
  kind: 'combo';
  selected_index: number | null;
  options: DropdownOptionStatus[];
}

export type ScopeStatus = ScopeCheckBoxStatus | ScopeComboStatus;

export interface OptimizationItemStatus {
  id: string;
  name: LocalizedText;
  item_type: string;
  source: string;
  current: ScopeStatus | null;
  default: ScopeStatus | null;
  system: ScopeStatus | null;
}

export interface OptimizationGroupStatus {
  id: string;
  name: LocalizedText;
  items: OptimizationItemStatus[];
}

export type SnapshotRecord = { kind: 'ShellRefresh'; refresh: string } | {
  kind: 'ValueState' | 'KeyTreeState' | 'MissingKey';
  key: string;
  value_name?: string;
  sam: number;
  previous?: unknown;
};

export type RegistryState =
  | { kind: 'missing' }
  | { kind: 'value'; display: string; digest: string }
  | { kind: 'tree'; values: number; subkeys: number; digest: string };

export interface RestoreEntry {
  key: string;
  value_name: string | null;
  sam: number;
  previous: RegistryState;
  applied: RegistryState | null;
  current: RegistryState;
  status: 'ready' | 'unchanged' | 'conflict' | 'unverified';
}

export interface RestorePreview {
  fingerprint: string;
  entries: RestoreEntry[];
}

export interface RegistrySnapshot {
  id: string;
  created_at: string;
  item_id: string;
  item_name: LocalizedText;
  scope: string;
  action_summary: string;
  restored: boolean;
  records: SnapshotRecord[];
}

export function pickText(t: LocalizedText | null | undefined, lang: Lang): string {
  if (!t) return '';
  return lang === 'en' ? t.en || t.zh : t.zh || t.en;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(idx === 0 ? 0 : 1) : val.toFixed(2)} ${units[idx]}`;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export class CleanupHistoryDamage extends ApiError {
  constructor(readonly fingerprint: string) {
    super('Damaged cleanup history', 422);
  }
}

const SESSION_STORAGE_KEY = 'dismnext-session-token';
let sessionState: {
  launchToken: string | null;
  token: string;
  exchange?: Promise<string>;
} | undefined;

function persistSession(token: string) {
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  try {
    if (token) window.sessionStorage.setItem(SESSION_STORAGE_KEY, token);
    else window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // The in-memory session still works when storage is unavailable.
  }
}

function getSessionState() {
  if (sessionState) return sessionState;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const manualToken = params.get('token');
  let token = manualToken && /^[0-9a-f]{64}$/.test(manualToken) ? manualToken : '';
  if (manualToken === null) {
    try {
      token = window.sessionStorage.getItem(SESSION_STORAGE_KEY) ?? '';
    } catch {
      // Launch token exchange does not need storage.
    }
  } else {
    persistSession(token);
  }
  sessionState = { launchToken: params.get('launch'), token };
  return sessionState;
}

function disconnected(status: number) {
  return new ApiError(
    'DismNext 会话已失效，请从桌面程序重新打开窗口。 / DismNext session expired. Reopen the window from the desktop app.',
    status,
  );
}

async function parseResponse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 422 && typeof data?.history_recovery === 'string'
      && /^[0-9a-f]{64}$/.test(data.history_recovery)) {
      throw new CleanupHistoryDamage(data.history_recovery);
    }
    throw new ApiError(data?.error || `HTTP ${res.status}`, res.status);
  }
  if (data === null) throw new ApiError('DismNext returned an invalid JSON response', res.status);
  return data as T;
}

async function exchangeLaunchToken(token: string): Promise<string> {
  const response = await fetch('/api/session', {
    method: 'POST',
    headers: { 'X-DismNext-Token': token },
  });
  const session = await parseResponse<{ token: string }>(response);
  return session.token;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const session = getSessionState();
  if (session.launchToken) {
    session.exchange ??= exchangeLaunchToken(session.launchToken)
      .then((token) => {
        session.token = token;
        session.launchToken = null;
        persistSession(token);
        return token;
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          session.launchToken = null;
          session.token = '';
          persistSession('');
          throw disconnected(error.status);
        }
        throw error;
      })
      .finally(() => { session.exchange = undefined; });
    await session.exchange;
  }
  const token = session.token;
  if (!token) throw disconnected(401);
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-DismNext-Token': token,
      ...(init?.headers ?? {}),
    },
  });
  try {
    return await parseResponse<T>(res);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401
      || (error.status === 403 && error.message === 'Missing or invalid DismNext session token'))) {
      if (session.token === token) {
        session.token = '';
        persistSession('');
      }
      throw disconnected(error.status);
    }
    throw error;
  }
}

export function trackDesktopWindow() {
  const session = getSessionState();
  if (!session.token && !session.launchToken) return;
  const id = crypto.randomUUID();
  let sequence = 0;
  const update = (open: boolean) => {
    void reqJson('/api/desktop/window', {
      method: 'POST',
      body: JSON.stringify({ id, open, sequence: ++sequence }),
      keepalive: !open,
    }).catch(() => {});
  };
  let heartbeat = window.setInterval(() => update(true), 25_000);
  update(true);
  window.addEventListener('pagehide', () => {
    window.clearInterval(heartbeat);
    update(false);
  });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    update(true);
    window.clearInterval(heartbeat);
    heartbeat = window.setInterval(() => update(true), 25_000);
  });
}

export interface DiskNodeUsage {
  logical_bytes: number;
  shared_bytes: number;
  shared_files: number;
  sparse_files: number;
  compressed_files: number;
  offline_entries: number;
  reparse_entries: number;
  unmeasured_files: number;
  unreadable_entries: number;
}

export interface DiskTreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  is_aggregate: boolean;
  is_cache_hint: boolean;
  aggregate_count: number;
  size_bytes: number;
  file_count: number;
  dir_count: number;
  ext: string | null;
  children: DiskTreeNode[];
  usage?: DiskNodeUsage;
}

export interface ExtensionStat {
  ext: string;
  description: LocalizedText;
  size_bytes: number;
  file_count: number;
  color: string;
}

export interface LargeFileEntry {
  path: string;
  name: string;
  ext: string;
  size_bytes: number;
  allocated_bytes?: number;
  link_count?: number;
  sparse?: boolean;
  compressed?: boolean;
}

export interface AllocatedDiskView {
  tree: DiskTreeNode;
  extensions: ExtensionStat[];
  largest_files: LargeFileEntry[];
  linked_bytes: number;
  linked_files: number;
  skipped_samples: { path: string; kind: 'offline' | 'reparse' | 'unreadable' | 'unmeasured' }[];
}

export type DiskAdviceResult =
  | { kind: 'unknown' | 'protected' | 'windows' | 'installer' | 'installed' }
  | { kind: 'windows_apps' | 'package_data'; package_name: string | null }
  | { kind: 'component'; label: string }
  | { kind: 'rule'; id: string; name: LocalizedText };

export interface DiskPreset {
  label: LocalizedText;
  path: string;
}

export interface DiskAnalysisReport {
  root_path: string;
  history_item?: DiskHistoryItem;
  scan_started_at: string;
  elapsed_ms: number;
  total_bytes: number;
  allocation?: DiskAllocation;
  allocated_view?: AllocatedDiskView;
  total_files: number;
  total_dirs: number;
  tree: DiskTreeNode;
  extensions: ExtensionStat[];
  largest_files: LargeFileEntry[];
}

export interface DiskHistoryItem {
  id: string;
  root_id: string;
  root_path: string;
  recorded_at: string;
  total_bytes: number;
  total_files: number;
  total_dirs: number;
  unreadable: number;
  is_admin: boolean;
}

export interface DiskChange {
  path: string;
  before_bytes: number | null;
  after_bytes: number | null;
  rule_id: string | null;
  created_since?: boolean;
}

export interface DiskComparison {
  before: DiskHistoryItem;
  after: DiskHistoryItem;
  directories: DiskChange[];
  directory_changes: number;
  large_files: DiskChange[];
  large_file_changes: number;
}

export type DiskAllocation =
  | {
      status: 'measured';
      allocated_bytes: number;
      hard_link_aliases: number;
      unmeasured_files: number;
      unreadable_entries: number;
    }
  | { status: 'unsupported_file_system' | 'unavailable' };

export type StartupScope = 'user' | 'system';

export interface StartupItem {
  id: string;
  name: string;
  command: string;
  target_path: string | null;
  location: string;
  scope: StartupScope;
  enabled: boolean;
  target_exists: boolean;
}

export type StartupSignature =
  | 'valid'
  | 'unsigned'
  | 'untrusted'
  | 'hash_mismatch'
  | 'unsupported'
  | 'missing_target'
  | 'unresolved_target'
  | 'unavailable';

export interface StartupInspection {
  origin: { kind: 'registry'; key_path: string; value_name: string }
    | { kind: 'startup_folder'; path: string };
  target: {
    path: string | null;
    signature: StartupSignature;
    signer: string | null;
    company: string | null;
  };
}

export interface WimInspection {
  path: string;
  images: {
    index: number;
    name: string | null;
    description: string | null;
    edition: string | null;
    architecture: string | null;
    version: string | null;
  }[];
  mounts: { status: 'available'; entries: MountedWim[] }
    | { status: 'access_denied' }
    | { status: 'unavailable'; error: string };
}

export interface MountedWim {
  image_path: string;
  mount_path: string;
  index: number;
  state: 'mounted' | 'mounting' | 'remountable' | 'invalid' | 'unknown';
  read_write: boolean;
}

export type AppxCategory = 'bloatware' | 'user_app' | 'framework' | 'system_core';

export interface AppxPackageInfo {
  package_full_name: string;
  name: string;
  display_name: LocalizedText;
  description: LocalizedText;
  version: string;
  arch: string;
  publisher_id: string;
  install_location: string;
  category: AppxCategory;
  protected: boolean;
}

export interface DriverPackageInfo {
  published_name: string;
  original_name: string;
  provider: string;
  class_name: string;
  class_guid: string;
  version: string;
  date: string;
  signer_name: string;
  repo_folder: string;
  repo_path: string;
  size_bytes: number;
  is_outdated_duplicate: boolean;
  cleanup_status: 'candidate' | 'in_use' | 'unknown' | 'other';
  newer_version: string | null;
}

export interface DriverListPayload {
  drivers: DriverPackageInfo[];
  total_bytes: number;
  outdated_count: number;
  outdated_bytes: number;
  default_backup_dir: string;
  deleted?: string[];
  errors?: string[];
}

export interface DriverBackupReport {
  target_dir: string;
  exported_count: number;
  total_bytes: number;
  manifest_path: string;
}

export type FeatureCategory =
  | 'virtualization'
  | 'developer'
  | 'security_ai'
  | 'network_smb'
  | 'print_media'
  | 'iis_web';

export interface WindowsFeatureInfo {
  name: string;
  display_name: LocalizedText;
  description: LocalizedText;
  category: FeatureCategory;
  enabled: boolean;
  high_impact: boolean;
}

export interface FeatureToggleOutcome {
  name: string;
  enabled: boolean;
  restart_required: boolean;
  output: string;
}

export interface InstallerCacheStatus {
  package_count: number;
  package_bytes: number;
  registry_complete: boolean;
  directory_complete: boolean;
  unmatched_count: number | null;
  unmatched_bytes: number | null;
}

export interface SystemTaskStatus {
  compact_os_enabled: boolean;
  compact_os_raw_output: string;
  outdated_drivers_count: number;
  outdated_drivers_bytes: number;
  installer_cache: InstallerCacheStatus;
}

export interface SystemTaskExecOutcome {
  task_id: string;
  success: boolean;
  output: string;
  status: SystemTaskStatus;
}

export interface ThirdPartyServiceItem {
  name: string;
  display_name: string;
  description: string;
  image_path: string;
  target_path: string | null;
  start_mode: 'auto' | 'manual' | 'disabled' | string;
  delayed_auto: boolean;
  target_exists: boolean;
}

export interface ScheduledTaskItem {
  path: string;
  name: string;
  command: string;
  enabled: boolean;
  state: string;
}

export interface OptimizationProfileEntry {
  item_id: string;
  scope: ScopeName;
  value: boolean | number;
}

export interface OptimizationPreset {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  entries: OptimizationProfileEntry[];
}

export interface OptimizationProfile {
  name: string;
  created_at: string;
  entries: OptimizationProfileEntry[];
}

export interface BatchApplyOutcome {
  applied_count: number;
  snapshots_created: number;
  warnings: string[];
}

export interface RestorePointInfo {
  sequence_number: number;
  description: string;
  creation_time: string;
  event_type: string;
}

export interface RescueActionOutcome {
  action_id: string;
  success: boolean;
  requires_restart: boolean;
  output: string;
}

export interface DuplicateFileEntry {
  path: string;
  name: string;
  modified_date: string;
  modified_unix: number;
  stamp?: string;
}

export interface DuplicateRecycleTarget {
  path: string;
  stamp: string;
}

export type DuplicateRecycleResult = { path: string } & (
  | { status: 'recycled'; size_bytes: number }
  | { status: 'skipped'; reason: 'keeper_unavailable' | 'changed' | 'missing' | 'same_file' | 'protected' | 'different_content' }
  | { status: 'failed'; error: string }
);

export type PathRecycleSkipReason = 'changed' | 'missing' | 'protected' | 'unverifiable';

export type PathRecyclePreview =
  | { status: 'ready'; stamp: string; size_bytes: number; file_count: number; dir_count: number }
  | { status: 'blocked'; reason: PathRecycleSkipReason };

export type PathRecycleResult = { path: string } & (
  | { status: 'recycled'; size_bytes: number; file_count: number; dir_count: number }
  | { status: 'skipped'; reason: PathRecycleSkipReason }
  | { status: 'failed'; error: string }
);

export interface PathRecyclePayload {
  item: PathRecycleResult;
  system: SystemInfo;
}

export interface DuplicateGroup {
  hash_hex: string;
  size_bytes: number;
  wasted_bytes: number;
  files: DuplicateFileEntry[];
}

export interface DuplicateScanReport {
  root_path: string;
  elapsed_ms: number;
  total_groups: number;
  total_wasted_bytes: number;
  groups: DuplicateGroup[];
}

export interface ScanProgress {
  phase: 'walking' | 'inventory' | 'component_store' | 'sampling' | 'hashing' | 'finishing' | 'verifying' | 'recycling';
  processed_files: number;
  total_files: number | null;
  bytes_read: number;
  can_cancel: boolean;
}

export type SpaceCategory = 'install' | 'data' | 'cache' | 'update' | 'runtime' | 'protected';

export interface AppSpaceLocation {
  path: string;
  category: SpaceCategory;
  allocated_bytes: number | null;
  partial: boolean;
}

export interface AppSpaceApp {
  cross_category_bytes: number | null;
  id: string;
  name: string;
  allocated_bytes: number | null;
  exclusive_bytes: number | null;
  shared_bytes: number | null;
  partial: boolean;
  rule_ids: string[];
  locations: AppSpaceLocation[];
}

export interface AppSpaceReport {
  apps: AppSpaceApp[];
  allocated_bytes: number | null;
  shared_bytes: number | null;
  file_count: number;
  hard_link_aliases: number;
  partial: boolean;
}

export type SystemAreaId = 'winsxs' | 'installer' | 'assembly' | 'drivers' | 'downloads';

export interface SystemLocation {
  key: string;
  path: string;
  allocated_bytes: number | null;
  partial: boolean;
}

export interface SystemArea {
  id: SystemAreaId;
  allocated_bytes: number | null;
  exclusive_bytes: number | null;
  shared_bytes: number | null;
  cross_category_bytes: number | null;
  partial: boolean;
  locations: SystemLocation[];
}

export interface ComponentAnalysis {
  status: 'ready' | 'partial' | 'requires_admin' | 'busy' | 'unavailable' | 'timeout';
  actual_size: string | null;
  shared_size: string | null;
  backups_size: string | null;
  cache_size: string | null;
  last_cleanup: string | null;
  reclaimable_packages: number | null;
  recommended: boolean | null;
}

export interface DriverLink {
  folder: string;
  provider: string;
  original_name: string;
  published_name: string;
  version: string;
  newer_version: string | null;
  status: 'in_use' | 'candidate' | 'other' | 'unknown';
}

export interface SystemSpaceReport {
  usage: Omit<AppSpaceReport, 'apps'> & { areas: SystemArea[] };
  component: ComponentAnalysis;
  installer: {
    partial: boolean;
    package_count: number;
    linked_count: number;
    conflict_count: number;
    products: { name: string; package_count: number; logical_bytes: number }[];
  };
  drivers: DriverLink[];
}

export type ScanRequest =
  | { kind: 'system_space' }
  | { kind: 'app_space'; package_hints?: string[] }
  | { kind: 'disk_analysis'; path: string; max_depth: number; measure_allocation?: boolean; save_history?: boolean }
  | { kind: 'duplicate_files'; path: string; min_size_bytes: number }
  | { kind: 'cleanup_rules'; scope?: CleanupScope }
  | { kind: 'developer_components' }
  | { kind: 'windows_apps'; package_hints?: string[] }
  | { kind: 'recycle_review'; path: string; is_dir: boolean; scan_started_at: string }
  | { kind: 'recycle_path'; path: string; stamp: string };

type JobStatus<T, P> =
  | { state: 'running' | 'cancelling'; progress: P }
  | { state: 'completed'; result: T }
  | { state: 'cancelled' }
  | { state: 'failed'; error: string };

export type ScanStatus<T> = JobStatus<T, ScanProgress>;

export type MaintenanceRequest =
  | { kind: 'feature'; name: string; enabled: boolean }
  | { kind: 'system_task'; task_id: string }
  | { kind: 'rescue'; action_id: string };

export interface MaintenanceResults {
  feature: { outcome: FeatureToggleOutcome; features: WindowsFeatureInfo[] };
  system_task: { outcome: SystemTaskExecOutcome; system: SystemInfo };
  rescue: RescueActionOutcome;
}

export interface MaintenanceProgress {
  program: string | null;
  percent: number | null;
  output: string;
}

export interface MaintenanceJob {
  id: number;
  request_id: string;
  title: string;
}

export interface OrphanDirEntry {
  name: string;
  path: string;
  scope_label: string;
  size_bytes: number;
  file_count: number;
  size_is_estimate: boolean;
  modified_date: string;
  scan_started_at: string;
}

export interface DeveloperComponent {
  kind: 'windows_sdk' | 'python' | 'dotnet_sdk' | 'dotnet_runtime' | 'desktop_runtime' | 'aspnet_runtime' | 'cuda' | 'cudnn';
  version: string;
  arch: string;
  paths: string[];
  apps: Pick<Win32AppInfo, 'id' | 'display_name'>[];
  managed_by_vs: boolean;
  allocated_bytes: number | null;
  accounted_bytes: number | null;
  file_count: number;
  partial: boolean;
  newer_version: string | null;
}

export interface DeveloperComponentReport {
  items: DeveloperComponent[];
  allocated_bytes: number | null;
  file_count: number;
  hard_link_aliases: number;
  partial: boolean;
}

export interface WindowsAppsVersion {
  package_full_name: string;
  version: string;
  arch: string;
  install_location: string;
  allocated_bytes: number | null;
  exclusive_bytes: number | null;
  partial: boolean;
  current_user: boolean | null;
  other_users: boolean | null;
  staged: boolean | null;
  framework: boolean;
  non_removable: boolean;
  dependents: string[];
  protected: boolean;
  can_manage: boolean;
}

interface WindowsAppsUsage {
  allocated_bytes: number | null;
  install_bytes: number | null;
  user_data_bytes: number | null;
  update_bytes: number | null;
  partial: boolean;
}

export interface WindowsAppsGroup extends WindowsAppsUsage {
  name: string;
  family_name: string;
  versions: WindowsAppsVersion[];
  multi_version: boolean;
}

export interface WindowsAppsReport extends WindowsAppsUsage {
  groups: WindowsAppsGroup[];
  file_count: number;
  hard_link_aliases: number;
  current_user_checked: boolean;
  all_users_checked: boolean;
  directory_listed: boolean;
  hints_matched: number;
}

export interface Win32AppInfo {
  id: string;
  key_name: string;
  display_name: string;
  publisher: string;
  display_version: string;
  install_date: string;
  install_location: string;
  uninstall_string: string;
  quiet_uninstall_string: string;
  estimated_size_bytes: number;
  scope: string;
  is_msi: boolean;
}

export interface AppLeftoverItem {
  path: string;
  kind: string;
  match_basis: 'registered_install_location' | 'application_name' | 'publisher_and_application_name';
  size_bytes: number;
  file_count: number;
  review?: { status: 'ready'; stamp: string } | { status: 'blocked'; reason: LeftoverSkipReason };
}

export type LeftoverSkipReason = 'changed' | 'missing' | 'protected' | 'unverifiable';

export type LeftoverRecycleResult = { path: string } & (
  | { status: 'recycled'; size_bytes: number }
  | { status: 'skipped'; reason: LeftoverSkipReason }
  | { status: 'failed'; error: string }
);

export interface Win32UninstallStatus {
  app_id: string;
  display_name: string;
  state: 'running' | 'awaiting_verification' | 'completed' | 'cancelled' | 'restart_required' | 'failed';
  exit_code: number | null;
}

export interface CustomRuleInput {
  id?: string;
  name_zh: string;
  name_en?: string;
  description_zh?: string;
  description_en?: string;
  level?: number;
  root_path: string;
  queries: string[];
  excluded: string[];
  flags?: string;
}

export interface ReportRuleSummary {
  id: string;
  name_zh: string;
  name_en: string;
  cleanable_bytes: number;
}

export interface HealthReportPayload {
  generated_at: string;
  health_score: number;
  score_notes: string[];
  os_summary: string;
  disk_root: string;
  disk_total_bytes: number;
  disk_free_bytes: number;
  disk_used_bytes: number;
  reclaimable_bytes: number;
  recommended_bytes: number;
  outdated_drivers_count: number;
  outdated_drivers_bytes: number;
  installer_cache: InstallerCacheStatus;
  enabled_startups: number;
  auto_services: number;
  enabled_tasks: number;
  installed_win32_apps: number;
  compact_os_enabled: boolean;
  top_cleanup_rules: ReportRuleSummary[];
  markdown: string;
  html: string;
}

export const api = {
  getSysInfo: () => reqJson<SysInfoPayload>('/api/sysinfo'),
  elevate: () =>
    reqJson<{ already_admin: boolean; relaunching: boolean }>('/api/sys/elevate', {
      method: 'POST',
    }),
  getCleanupRules: () => reqJson<CleanupRulesPayload>('/api/cleanup/rules'),
  getCleanupHistory: () => reqJson<CleanupHistory>('/api/cleanup/history'),
  setCleanupHistoryEnabled: (enabled: boolean) =>
    reqJson<CleanupHistory>('/api/cleanup/history/settings', { method: 'POST', body: JSON.stringify({ enabled }) }),
  deleteCleanupHistory: (id: string) =>
    reqJson<CleanupHistory>('/api/cleanup/history/delete', { method: 'POST', body: JSON.stringify({ id }) }),
  clearCleanupHistory: () =>
    reqJson<CleanupHistory>('/api/cleanup/history/clear', { method: 'POST', body: JSON.stringify({ confirm: true }) }),
  resetDamagedCleanupHistory: (fingerprint: string) =>
    reqJson<CleanupHistory>('/api/cleanup/history/reset', {
      method: 'POST', body: JSON.stringify({ confirm: true, fingerprint }),
    }),
  previewCleanup: (id: string, signal?: AbortSignal) =>
    reqJson<CleanupScanResult>(`/api/cleanup/preview?id=${encodeURIComponent(id)}`, { signal }),
  simulateCleanup: (rule_ids: string[], scope: CleanupScope = 'all') =>
    reqJson<{ report: CleanupExecutionReport }>('/api/cleanup/execute', {
      method: 'POST',
      body: JSON.stringify({ rule_ids, dry_run: true, scope }),
    }),
  reviewCleanup: (rule_ids: string[], scope: CleanupScope = 'all') =>
    reqJson<CleanupReview>('/api/cleanup/review', {
      method: 'POST',
      body: JSON.stringify({ rule_ids, scope }),
    }),
  confirmCleanup: (plan_id: string, acknowledgeArchiveLoss = false) =>
    reqJson<{ report: CleanupExecutionReport; before_disk: DiskStats; system: SystemInfo }>('/api/cleanup/confirm', {
      method: 'POST',
      body: JSON.stringify(acknowledgeArchiveLoss ? { plan_id, acknowledge_archive_loss: true } : { plan_id }),
    }),
  discardCleanupReview: (plan_id: string) =>
    reqJson<{ ok: boolean }>('/api/cleanup/discard-review', {
      method: 'POST',
      body: JSON.stringify({ plan_id }),
    }),
  getOptimizerGroups: () => reqJson<{ groups: OptimizationGroupStatus[] }>('/api/optimizer/groups'),
  applyOptimization: (item_id: string, scope: ScopeName, value: boolean | number) =>
    reqJson<{
      outcome: { snapshot: RegistrySnapshot | null; restart_hint: string | null; warnings: string[] };
      groups: OptimizationGroupStatus[];
    }>('/api/optimizer/apply', {
      method: 'POST',
      body: JSON.stringify({ item_id, scope, value }),
    }),
  getSnapshots: () => reqJson<{ snapshots: RegistrySnapshot[] }>('/api/snapshots'),
  previewSnapshot: (snapshot_id: string) =>
    reqJson<RestorePreview>('/api/snapshots/preview', {
      method: 'POST',
      body: JSON.stringify({ snapshot_id }),
    }),
  restoreSnapshot: (snapshot_id: string, fingerprint: string, allow_unverified: boolean) =>
    reqJson<{ restored: RegistrySnapshot; groups: OptimizationGroupStatus[] }>(
      '/api/snapshots/restore',
      {
        method: 'POST',
        body: JSON.stringify({ snapshot_id, fingerprint, allow_unverified }),
      }
    ),
  getDiskPresets: () => reqJson<{ presets: DiskPreset[] }>('/api/diskmap/presets'),
  getDiskAdvice: (path: string, signal: AbortSignal) =>
    reqJson<DiskAdviceResult>('/api/diskmap/advice', {
      method: 'POST', body: JSON.stringify({ path }), signal,
    }),
  listDiskHistory: () => reqJson<{ items: DiskHistoryItem[] }>('/api/diskmap/history', { cache: 'no-store' }),
  compareDiskHistory: (beforeId: string, afterId: string) =>
    reqJson<DiskComparison>('/api/diskmap/history/compare', {
      method: 'POST', body: JSON.stringify({ before_id: beforeId, after_id: afterId }),
    }),
  diskHistoryTrend: (rootId: string, path: string) =>
    reqJson<{ points: { id: string; bytes: number | null }[] }>('/api/diskmap/history/trend', {
      method: 'POST', body: JSON.stringify({ root_id: rootId, path }),
    }),
  deleteDiskHistory: (id: string) =>
    reqJson<{ ok: boolean }>('/api/diskmap/history/delete', {
      method: 'POST', body: JSON.stringify({ id }),
    }),
  startScan: (request: ScanRequest) => reqJson<{ id: number }>('/api/scans/start', {
    method: 'POST',
    body: JSON.stringify(request),
  }),
  getScanStatus: <T>(id: number) => reqJson<ScanStatus<T>>(`/api/scans/status?id=${id}`, {
    cache: 'no-store',
  }),
  cancelScan: (id: number) => reqJson<{ ok: boolean }>('/api/scans/cancel', {
    method: 'POST',
    body: JSON.stringify({ id }),
    keepalive: true,
  }),
  revealInExplorer: (path: string) =>
    reqJson<{ ok: boolean }>('/api/diskmap/reveal', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  reviewRecyclePath: (path: string, is_dir: boolean, scan_started_at: string) =>
    reqJson<PathRecyclePreview>('/api/diskmap/recycle/review', {
      method: 'POST',
      body: JSON.stringify({ path, is_dir, scan_started_at }),
    }),
  recyclePath: (path: string, stamp: string) =>
    reqJson<{ item: PathRecycleResult; system: SystemInfo }>('/api/diskmap/recycle', {
      method: 'POST',
      body: JSON.stringify({ path, stamp }),
    }),
  recycleDuplicates: (keeper: DuplicateRecycleTarget, candidates: DuplicateRecycleTarget[]) =>
    reqJson<{ items: DuplicateRecycleResult[]; system: SystemInfo }>('/api/diskmap/recycle-duplicates', {
      method: 'POST',
      body: JSON.stringify({ keeper, candidates }),
    }),
  getStartupItems: () => reqJson<{ items: StartupItem[] }>('/api/startup/list'),
  inspectStartupItem: (id: string) =>
    reqJson<StartupInspection>('/api/startup/inspect', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),
  toggleStartup: (id: string, enabled: boolean) =>
    reqJson<{ item: StartupItem; items: StartupItem[] }>('/api/startup/toggle', {
      method: 'POST',
      body: JSON.stringify({ id, enabled }),
    }),
  getAppxPackages: () => reqJson<{ packages: AppxPackageInfo[] }>('/api/appx/list', { cache: 'no-store' }),
  removeAppxPackage: (package_full_name: string) =>
    reqJson<{ removed: string; packages: AppxPackageInfo[] }>('/api/appx/remove', {
      method: 'POST',
      body: JSON.stringify({ package_full_name }),
    }),
  getDrivers: () => reqJson<DriverListPayload>('/api/drivers/list'),
  exportDrivers: (target_dir: string, published_names: string[] | null) =>
    reqJson<DriverBackupReport>('/api/drivers/export', {
      method: 'POST',
      body: JSON.stringify({ target_dir, published_names }),
    }),
  deleteDrivers: (published_names: string[]) =>
    reqJson<DriverListPayload>('/api/drivers/delete', {
      method: 'POST',
      body: JSON.stringify({ published_names }),
    }),
  startMaintenance: (request: MaintenanceRequest, title: string, request_id: string) => reqJson<{ id: number }>('/api/maintenance/start', {
    method: 'POST',
    // In the native administrator window the host waits for a user decision.
    signal: getSessionState().token === 'native-webview' ? undefined : AbortSignal.timeout(10_000),
    body: JSON.stringify({ ...request, title, request_id }),
  }),
  getActiveMaintenance: () => reqJson<{ active: MaintenanceJob | null; recent: MaintenanceJob[] }>(
    '/api/maintenance/active', { signal: AbortSignal.timeout(10_000) }),
  getMaintenanceStatus: <T>(id: number) => reqJson<JobStatus<T, MaintenanceProgress>>(
    `/api/maintenance/status?id=${id}`, { signal: AbortSignal.timeout(10_000) }),
  cancelMaintenance: (id: number) => reqJson<{ ok: boolean }>('/api/maintenance/cancel', {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ id }),
  }),
  getFeatures: () => reqJson<{ features: WindowsFeatureInfo[] }>('/api/features/list'),
  getSysTaskStatus: () => reqJson<SystemTaskStatus>('/api/systasks/status'),
  inspectFileLocks: (path: string) =>
    reqJson<{ processes: LockingProcessInfo[] }>('/api/lockcheck/inspect', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  terminateLockingProcess: (path: string, pid: number, process_start_time: string) =>
    reqJson<{ ok: boolean; message: string }>('/api/lockcheck/terminate', {
      method: 'POST',
      body: JSON.stringify({ path, pid, process_start_time }),
    }),
  getServices: () => reqJson<{ services: ThirdPartyServiceItem[] }>('/api/startup/services'),
  setServiceMode: (name: string, start_mode: string) =>
    reqJson<{ service: ThirdPartyServiceItem; services: ThirdPartyServiceItem[] }>(
      '/api/startup/services/mode',
      {
        method: 'POST',
        body: JSON.stringify({ name, start_mode }),
      }
    ),
  getScheduledTasks: () => reqJson<{ tasks: ScheduledTaskItem[] }>('/api/startup/tasks'),
  toggleScheduledTask: (path: string, enabled: boolean) =>
    reqJson<{ tasks: ScheduledTaskItem[] }>('/api/startup/tasks/toggle', {
      method: 'POST',
      body: JSON.stringify({ path, enabled }),
    }),
  getOptPresets: () => reqJson<{ presets: OptimizationPreset[] }>('/api/optimizer/presets'),
  applyOptBatch: (entries: OptimizationProfileEntry[]) =>
    reqJson<{ outcome: BatchApplyOutcome; groups: OptimizationGroupStatus[] }>(
      '/api/optimizer/batch',
      {
        method: 'POST',
        body: JSON.stringify({ entries }),
      }
    ),
  exportOptProfile: () => reqJson<OptimizationProfile>('/api/optimizer/profile/export'),
  getRestorePoints: () => reqJson<{ points: RestorePointInfo[] }>('/api/rescue/restore-points'),
  createRestorePoint: (description: string) =>
    reqJson<{ message: string; points: RestorePointInfo[] }>(
      '/api/rescue/restore-points/create',
      {
        method: 'POST',
        body: JSON.stringify({ description }),
      }
    ),
  inspectWim: (path: string) =>
    reqJson<WimInspection>('/api/rescue/wim/inspect', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  getOrphanDirs: () => reqJson<{ orphans: OrphanDirEntry[] }>('/api/diskmap/orphans'),
  getWin32Apps: () => reqJson<{ apps: Win32AppInfo[] }>('/api/uninstaller/list', { cache: 'no-store' }),
  scanAppLeftovers: (display_name: string, publisher: string, install_location: string) =>
    reqJson<{ leftovers: AppLeftoverItem[] }>('/api/uninstaller/leftovers', {
      method: 'POST',
      body: JSON.stringify({ display_name, publisher, install_location }),
    }),
  recycleAppLeftovers: (targets: { path: string; stamp: string }[]) =>
    reqJson<{ items: LeftoverRecycleResult[] }>('/api/uninstaller/leftovers/recycle', {
      method: 'POST',
      body: JSON.stringify({ targets }),
    }),
  uninstallWin32App: (app_id: string, use_quiet: boolean) =>
    reqJson<Win32UninstallStatus>('/api/uninstaller/uninstall', {
      method: 'POST',
      body: JSON.stringify({ app_id, use_quiet }),
    }),
  getWin32UninstallStatus: () =>
    reqJson<{ uninstall: Win32UninstallStatus | null }>('/api/uninstaller/uninstall/status'),
  scanWin32UninstallLeftovers: (app_id: string) =>
    reqJson<{ leftovers: AppLeftoverItem[] }>('/api/uninstaller/uninstall/leftovers', {
      method: 'POST',
      body: JSON.stringify({ app_id }),
    }),
  dismissWin32Uninstall: (app_id: string) =>
    reqJson<Record<string, never>>('/api/uninstaller/uninstall/dismiss', {
      method: 'POST',
      body: JSON.stringify({ app_id }),
    }),
  testCustomRule: (input: CustomRuleInput) =>
    reqJson<CleanupScanResult>('/api/cleanup/custom/test', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  saveCustomRule: (input: CustomRuleInput) =>
    reqJson<{ saved: CleanupScanResult; items: CleanupRuleEntry[] }>('/api/cleanup/custom/save', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteCustomRule: (rule_id: string) =>
    reqJson<{ items: CleanupRuleEntry[] }>('/api/cleanup/custom/delete', {
      method: 'POST',
      body: JSON.stringify({ rule_id }),
    }),
  exportHealthReport: (lang: Lang) => reqJson<HealthReportPayload>(`/api/report/export?lang=${lang}`),
};
