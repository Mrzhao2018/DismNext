import { VirtualList } from './VirtualList';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
  Menu,
  MenuButton,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Select,
  Spinner,
  Switch,
  Tab,
  TabList,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular,
  Copy16Regular,
  FolderOpen16Regular,
  LockClosed16Regular,
  Search20Regular,
  Warning16Regular,
} from '@fluentui/react-icons';
import {
  Lang,
  ScheduledTaskItem,
  StartupInspection,
  StartupItem,
  StartupSignature,
  ThirdPartyServiceItem,
  api,
} from '../api';

interface Props {
  lang: Lang;
  isAdmin: boolean;
}

type StartupMode = 'run' | 'services' | 'tasks';

const signatureLabels: Record<StartupSignature, Record<Lang, string>> = {
  valid: { zh: '签名有效', en: 'Valid signature' },
  unsigned: { zh: '未签名', en: 'Unsigned' },
  untrusted: { zh: '签名不受信任', en: 'Untrusted signature' },
  hash_mismatch: { zh: '签名与文件内容不匹配', en: 'Signature does not match file contents' },
  unsupported: { zh: '此文件类型不支持签名验证', en: 'Signature verification unsupported for this file type' },
  missing_target: { zh: '找不到目标文件', en: 'Target file missing' },
  unresolved_target: { zh: '无法确定本地目标文件', en: 'Local target could not be determined' },
  unavailable: { zh: '暂时无法验证签名', en: 'Signature could not be verified' },
};

interface InspectionRequest {
  name: string;
  details?: StartupInspection;
  error?: string;
}

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', gap: '12px', overflowY: 'auto',
  },
  toolbar: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px 12px',
  },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px', minWidth: 0 },
  listCard: {
    flex: '1 0 260px', overflow: 'hidden', display: 'flex', flexDirection: 'column',
    borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralBackground1,
  },
  filters: {
    padding: '12px 16px', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 14px',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
  },
  row: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
    gap: '4px 12px', padding: '12px 16px', borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
    ':hover': { backgroundColor: tokens.colorNeutralBackground2 },
  },
  description: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0, flex: '1 1 228px', overflowWrap: 'anywhere' },
  actions: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 8px', marginLeft: 'auto' },
  muted: { color: tokens.colorNeutralForeground3 },
  notice: {
    display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '8px 16px', alignItems: 'center',
    backgroundColor: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground2,
  },
  command: {
    cursor: 'pointer', color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200,
    overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', listStylePosition: 'inside',
    ':hover': { color: tokens.colorBrandForeground1 },
  },
  inspection: { display: 'flex', flexDirection: 'column', gap: '14px' },
  inspectionSection: {
    display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '6px', overflowWrap: 'anywhere',
  },
  sourcePath: {
    color: tokens.colorNeutralForeground2, fontFamily: tokens.fontFamilyMonospace,
    overflowWrap: 'anywhere', userSelect: 'text', padding: '6px 8px',
    borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2,
  },
});

function CommandPath({ command, label }: { command: string; label?: string }) {
  const styles = useStyles();
  return (
    <details>
      <summary className={styles.command} title={command}>{label || command}</summary>
      {label && <Text size={200} block className={styles.sourcePath}>{label}</Text>}
      <Text size={200} block className={styles.sourcePath}>{command}</Text>
    </details>
  );
}
export const StartupView: React.FC<Props> = ({ lang, isAdmin }) => {
  const styles = useStyles();
  const [mode, setMode] = useState<StartupMode>('run');
  const zh = lang === 'zh';

  // Run entries
  const [items, setItems] = useState<StartupItem[]>([]);
  const [loadingRun, setLoadingRun] = useState(true);
  const [scopeFilter, setScopeFilter] = useState<'all' | 'user' | 'system'>('all');
  const [onlyEnabled, setOnlyEnabled] = useState(false);

  // Services
  const [services, setServices] = useState<ThirdPartyServiceItem[]>([]);
  const [loadingServices, setLoadingServices] = useState(false);
  const [servicesLoaded, setServicesLoaded] = useState(false);

  // Scheduled tasks
  const [tasks, setTasks] = useState<ScheduledTaskItem[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [tasksLoaded, setTasksLoaded] = useState(false);

  const [search, setSearch] = useState('');
  const deferredSearch = React.useDeferredValue(search);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inspection, setInspection] = useState<InspectionRequest | null>(null);
  const [inspectionActionError, setInspectionActionError] = useState<string | null>(null);
  const [sourceCopied, setSourceCopied] = useState(false);
  const inspected = inspection?.details;
  const origin = inspected?.origin;

  const openInspection = async (item: StartupItem) => {
    const request = { name: item.name };
    setInspection(request);
    setInspectionActionError(null);
    setSourceCopied(false);
    try {
      const details = await api.inspectStartupItem(item.id);
      setInspection((previous) => previous === request ? { ...request, details } : previous);
    } catch (error) {
      setInspection((previous) => previous === request ? { ...request, error: String(error) } : previous);
    }
  };

  const copyRegistryPath = async (path: string) => {
    setInspectionActionError(null);
    try {
      await navigator.clipboard.writeText(path);
      setSourceCopied(true);
    } catch (error) {
      setInspectionActionError(String(error));
    }
  };

  const revealStartupFile = async (path: string) => {
    setInspectionActionError(null);
    try {
      await api.revealInExplorer(path);
    } catch (error) {
      setInspectionActionError(String(error));
    }
  };

  const loadRun = async () => {
    setLoadingRun(true);
    setErrorMsg(null);
    try {
      const res = await api.getStartupItems();
      setItems(res.items);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLoadingRun(false);
    }
  };

  const loadServices = async () => {
    setLoadingServices(true);
    setErrorMsg(null);
    try {
      const res = await api.getServices();
      setServices(res.services);
      setServicesLoaded(true);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLoadingServices(false);
    }
  };

  const loadTasks = async () => {
    setLoadingTasks(true);
    setErrorMsg(null);
    try {
      const res = await api.getScheduledTasks();
      setTasks(res.tasks);
      setTasksLoaded(true);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLoadingTasks(false);
    }
  };

  useEffect(() => {
    void loadRun();
  }, []);

  useEffect(() => {
    if (mode === 'services' && !servicesLoaded) {
      void loadServices();
    } else if (mode === 'tasks' && !tasksLoaded) {
      void loadTasks();
    }
  }, [mode, servicesLoaded, tasksLoaded]);

  const filteredRun = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return items.filter((it) => {
      if (scopeFilter !== 'all' && it.scope !== scopeFilter) return false;
      if (onlyEnabled && !it.enabled) return false;
      if (!q) return true;
      return (
        it.name.toLowerCase().includes(q) ||
        it.command.toLowerCase().includes(q) ||
        it.location.toLowerCase().includes(q)
      );
    });
  }, [items, scopeFilter, onlyEnabled, deferredSearch]);

  const filteredServices = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return services.filter((s) => {
      if (onlyEnabled && s.start_mode !== 'auto') return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.display_name.toLowerCase().includes(q) ||
        s.image_path.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      );
    });
  }, [services, onlyEnabled, deferredSearch]);

  const filteredTasks = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return tasks.filter((t) => {
      if (onlyEnabled && !t.enabled) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.path.toLowerCase().includes(q) ||
        t.command.toLowerCase().includes(q)
      );
    });
  }, [tasks, onlyEnabled, deferredSearch]);

  const enabledRunCount = useMemo(() => items.filter((i) => i.enabled).length, [items]);
  const autoServiceCount = useMemo(
    () => services.filter((s) => s.start_mode === 'auto').length,
    [services]
  );
  const enabledTaskCount = useMemo(() => tasks.filter((t) => t.enabled).length, [tasks]);

  const handleToggleRun = async (it: StartupItem, nextEnabled: boolean) => {
    setBusyId(it.id);
    setErrorMsg(null);
    try {
      const res = await api.toggleStartup(it.id, nextEnabled);
      setItems(res.items);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleServiceMode = async (svcName: string, nextMode: 'auto' | 'manual' | 'disabled') => {
    setBusyId(svcName);
    setErrorMsg(null);
    try {
      const res = await api.setServiceMode(svcName, nextMode);
      setServices(res.services);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleTask = async (taskPath: string, nextEnabled: boolean) => {
    setBusyId(taskPath);
    setErrorMsg(null);
    try {
      const res = await api.toggleScheduledTask(taskPath, nextEnabled);
      setTasks(res.tasks);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const refreshCurrent = () => {
    if (mode === 'run') void loadRun();
    else if (mode === 'services') void loadServices();
    else void loadTasks();
  };

  const loading = mode === 'run' ? loadingRun : mode === 'services' ? loadingServices : loadingTasks;
  const shown = mode === 'run' ? filteredRun.length : mode === 'services' ? filteredServices.length : filteredTasks.length;
  const enabled = mode === 'run' ? enabledRunCount : mode === 'services' ? autoServiceCount : enabledTaskCount;
  const searchLabel = zh ? '搜索名称、路径或命令' : 'Search names, paths or commands';
  const busy = busyId !== null;
  const serviceModes = [
    { value: 'auto', label: zh ? '自动' : 'Auto' },
    { value: 'manual', label: zh ? '手动' : 'Manual' },
    { value: 'disabled', label: zh ? '禁用' : 'Disabled' },
  ] as const;
  const reveal = (path: string) => (
    <Button size="small" appearance="subtle" icon={<FolderOpen16Regular />} title={path}
      onClick={() => { void api.revealInExplorer(path).catch((error) => setErrorMsg(String(error))); }}>
      {zh ? '定位' : 'Reveal'}
    </Button>
  );

  return (
    <div className={styles.root}>
      {errorMsg && <MessageBar intent="error"><MessageBarBody>{errorMsg}</MessageBarBody></MessageBar>}
      <div className={styles.toolbar}>
        <TabList aria-label={zh ? '启动类型' : 'Startup type'} selectedValue={mode}
          style={{ flexWrap: 'wrap' }} onTabSelect={(_, d) => setMode(d.value as StartupMode)}>
          <Tab value="run">{zh ? '常规自启' : 'Startup apps'} {items.length}</Tab>
          <Tab value="services">{zh ? '第三方服务' : 'Third-party services'} {servicesLoaded && services.length}</Tab>
          <Tab value="tasks">{zh ? '计划任务' : 'Scheduled tasks'} {tasksLoaded && tasks.length}</Tab>
        </TabList>
        <Button icon={<ArrowClockwise20Regular />} disabled={loading || busy} onClick={refreshCurrent}>
          {zh ? '刷新' : 'Refresh'}
        </Button>
      </div>

      <div className={styles.listCard}>
        <div className={styles.filters}>
          <Input contentBefore={<Search20Regular />} value={search} onChange={(_, d) => setSearch(d.value)}
            aria-label={searchLabel} placeholder={searchLabel} style={{ flex: '1 1 220px', minWidth: 0 }} />
          {mode === 'run' && (
            <Select aria-label={zh ? '启动范围' : 'Startup scope'} value={scopeFilter}
              onChange={(_, d) => setScopeFilter(d.value as 'all' | 'user' | 'system')}>
              <option value="all">{zh ? '全部范围' : 'All scopes'}</option>
              <option value="user">{zh ? '当前用户' : 'User'}</option>
              <option value="system">{zh ? '全局' : 'System'}</option>
            </Select>
          )}
          <Switch checked={onlyEnabled} onChange={(_, d) => setOnlyEnabled(d.checked)}
            label={mode === 'services' ? (zh ? '仅看自启' : 'Auto only') : (zh ? '仅看已启用' : 'Enabled only')} />
          {!loading && <Text size={200} className={styles.muted} role="status">
            {zh ? '显示 ' + shown + ' 项' : shown + ' shown'} · {mode === 'services'
              ? (zh ? '共自启 ' + enabled : enabled + ' auto in total') : (zh ? '共启用 ' + enabled : enabled + ' enabled in total')}
          </Text>}
        </div>
        {!isAdmin && mode !== 'run' && (
          <div className={styles.notice}>
            <LockClosed16Regular />
            <Text size={200}>{mode === 'services'
              ? (zh ? '修改服务启动方式需要管理员权限。' : 'Changing service startup modes requires administrator access.')
              : (zh ? '部分系统级任务需要管理员权限才能修改。' : 'Some system tasks require administrator access to change.')}
            </Text>
          </div>
        )}
        {loading ? (
          <div style={{ padding: 30 }}><Spinner label={zh ? '正在读取启动信息…' : 'Loading startup entries…'} /></div>
        ) : !shown ? (
          <div style={{ padding: 20 }} className={styles.line}>
            <Text className={styles.muted}>{zh ? '当前筛选下没有匹配的项目。' : 'No entries match the current filters.'}</Text>
            {(search || onlyEnabled || (mode === 'run' && scopeFilter !== 'all')) &&
              <Button size="small" appearance="subtle" onClick={() => {
                setSearch('');
                setOnlyEnabled(false);
                setScopeFilter('all');
              }}>{zh ? '清除筛选' : 'Clear filters'}</Button>}
          </div>
        ) : mode === 'run' ? (
          <VirtualList rows={filteredRun} getKey={(it) => it.id} gap={0} label={zh ? '启动项' : 'Startup items'} renderRow={(it) => {
            const locked = it.scope === 'system' && !isAdmin;
            return (
              <div className={styles.row}>
                <div className={styles.description}>
                  <div className={styles.line}>
                    <Text weight="semibold">{it.name}</Text>
                    <Text size={200} className={styles.muted}>{it.location}</Text>
                    {!it.target_exists && <Badge appearance="tint" color="warning" icon={<Warning16Regular />}>
                      {zh ? '未定位目标' : 'Target not found'}
                    </Badge>}
                  </div>
                  {it.command && <CommandPath command={it.command} />}
                </div>
                <div className={styles.actions}>
                  <Button size="small" appearance="subtle" onClick={() => void openInspection(it)}>
                    {zh ? '来源与签名' : 'Source and signature'}
                  </Button>
                  {it.target_path && it.target_exists && reveal(it.target_path)}
                  {locked && <LockClosed16Regular aria-label={zh ? '修改需管理员权限' : 'Administrator required'} />}
                  <Switch aria-label={it.name} checked={it.enabled} disabled={busy || locked}
                    title={locked ? (zh ? '修改需管理员权限' : 'Administrator required') : undefined}
                    onChange={(_, d) => void handleToggleRun(it, d.checked)} />
                </div>
              </div>
            );
          }} />
        ) : mode === 'services' ? (
          <VirtualList rows={filteredServices} getKey={(svc) => svc.name} gap={0}
            label={zh ? '后台服务' : 'Services'} renderRow={(svc) => {
              const delayed = svc.start_mode === 'auto' && svc.delayed_auto;
              const currentMode = delayed ? (zh ? '延迟自启' : 'Auto (delayed)')
                : serviceModes.find(({ value }) => value === svc.start_mode)?.label || svc.start_mode || (zh ? '未知' : 'Unknown');
              return (
                <div className={styles.row}>
                  <div className={styles.description}>
                    <div className={styles.line}>
                      <Text weight="semibold">{svc.display_name || svc.name}</Text>
                      {svc.display_name && svc.name !== svc.display_name &&
                        <Text size={200} className={styles.muted}>{svc.name}</Text>}
                      {!svc.target_exists && <Badge appearance="tint" color="warning">
                        {zh ? '执行文件缺失' : 'Binary missing'}
                      </Badge>}
                    </div>
                    {svc.description && <Text size={200} title={svc.description} truncate wrap={false}>
                      {svc.description}
                    </Text>}
                    {svc.image_path && <CommandPath command={svc.image_path} />}
                  </div>
                  <div className={styles.actions}>
                    {svc.target_path && svc.target_exists && reveal(svc.target_path)}
                    <Menu>
                      <MenuTrigger disableButtonEnhancement>
                        <MenuButton disabled={!isAdmin || busy}
                          aria-label={svc.name + (zh ? ' 启动方式 ' : ' startup mode ') + currentMode}>
                          {currentMode}
                        </MenuButton>
                      </MenuTrigger>
                      <MenuPopover>
                        <MenuList>
                          {serviceModes.map(({ value, label }) => (
                            <MenuItem key={value} disabled={!isAdmin || busy || (!delayed && svc.start_mode === value)}
                              onClick={() => void handleServiceMode(svc.name, value)}>
                              {zh ? '改为' + label : 'Set to ' + label}
                            </MenuItem>
                          ))}
                        </MenuList>
                      </MenuPopover>
                    </Menu>
                  </div>
                </div>
              );
            }} />
        ) : (
          <VirtualList rows={filteredTasks} getKey={(task) => task.path} gap={0}
            label={zh ? '计划任务' : 'Scheduled tasks'} renderRow={(task) => (
              <div className={styles.row}>
                <div className={styles.description}>
                  <div className={styles.line}>
                    <Text weight="semibold">{task.name}</Text>
                    <Badge appearance="tint" color={task.enabled ? 'success' : 'subtle'}>{task.state}</Badge>
                  </div>
                  <CommandPath label={task.path} command={task.command || (zh ? '触发器或 COM 处理程序' : 'Trigger or COM handler')} />
                </div>
                <Switch aria-label={task.name} checked={task.enabled} disabled={busy}
                  onChange={(_, d) => void handleToggleTask(task.path, d.checked)} />
              </div>
            )} />
        )}
      </div>
      <Dialog
        open={inspection !== null}
        onOpenChange={(_, data) => { if (!data.open) setInspection(null); }}
      >
        <DialogSurface style={{ maxWidth: 600 }}>
          <DialogBody>
            <DialogTitle>{inspection?.name}</DialogTitle>
            <DialogContent className={styles.inspection}>
              {inspection?.error ? (
                <MessageBar intent="error"><MessageBarBody>{inspection.error}</MessageBarBody></MessageBar>
              ) : inspected ? (
                <>
                  <section className={styles.inspectionSection}>
                    <Text weight="semibold">{lang === 'zh' ? '启动来源' : 'Startup source'}</Text>
                    {origin?.kind === 'registry' ? (
                      <>
                        <Text className={styles.sourcePath}>{origin.key_path}</Text>
                        <Text size={200}>
                          {lang === 'zh' ? '注册表值名' : 'Registry value'} · {origin.value_name}
                        </Text>
                        <Button
                          size="small"
                          icon={<Copy16Regular />}
                          onClick={() => void copyRegistryPath(origin.key_path)}
                        >
                          {sourceCopied
                            ? (lang === 'zh' ? '已复制' : 'Copied')
                            : (lang === 'zh' ? '复制注册表路径' : 'Copy registry path')}
                        </Button>
                      </>
                    ) : origin?.kind === 'startup_folder' && (
                      <>
                        <Text className={styles.sourcePath}>{origin.path}</Text>
                        <Button
                          size="small"
                          icon={<FolderOpen16Regular />}
                          onClick={() => void revealStartupFile(origin.path)}
                        >
                          {lang === 'zh' ? '定位启动文件' : 'Reveal Startup File'}
                        </Button>
                      </>
                    )}
                  </section>
                  <section className={styles.inspectionSection}>
                    <Text weight="semibold">{lang === 'zh' ? '启动目标签名' : 'Launch file signature'}</Text>
                    {inspected.target.path && (
                      <Text className={styles.sourcePath}>{inspected.target.path}</Text>
                    )}
                    <Badge
                      appearance="tint"
                      color={inspected.target.signature === 'valid' ? 'success' : 'subtle'}
                    >
                      {signatureLabels[inspected.target.signature][lang]}
                    </Badge>
                    {inspected.target.signer && (
                      <Text size={200}>
                        {lang === 'zh' ? '证书签名者' : 'Certificate signer'} · {inspected.target.signer}
                      </Text>
                    )}
                    {inspected.target.company && (
                      <Text size={200}>
                        {lang === 'zh' ? '文件声明的公司' : 'Company from file metadata'} · {inspected.target.company}
                      </Text>
                    )}
                    <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                      {lang === 'zh'
                        ? '核对启动命令指定的文件或快捷方式目标。命令参数可能另外引用文件。'
                        : 'Checks the file named by the startup command or the shortcut target. Arguments may reference other files.'}
                    </Text>
                  </section>
                  {inspectionActionError && (
                    <MessageBar intent="error"><MessageBarBody>{inspectionActionError}</MessageBarBody></MessageBar>
                  )}
                </>
              ) : (
                <Spinner label={lang === 'zh' ? '正在读取来源并验证签名…' : 'Checking source and signature…'} />
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setInspection(null)}>
                {lang === 'zh' ? '关闭' : 'Close'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
