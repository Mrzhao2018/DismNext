import { VirtualList } from './VirtualList';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Checkbox,
  Menu,
  MenuButton,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  SearchBox,
  Select,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  Switch,
  Tab,
  TabList,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowDownload20Regular, ArrowUpload20Regular, Desktop20Regular, People20Regular, Person20Regular, Warning16Regular,
} from '@fluentui/react-icons';
import {
  Lang,
  OptimizationGroupStatus,
  OptimizationPreset,
  OptimizationProfile,
  OptimizationProfileEntry,
  RegistrySnapshot,
  ScopeName,
  ScopeStatus,
  api,
  pickText,
} from '../api';

interface Props {
  lang: Lang;
  groups: OptimizationGroupStatus[];
  onGroupsUpdated: (groups: OptimizationGroupStatus[]) => void;
  onSnapshotCreated: (snap: RegistrySnapshot) => void;
  onJumpToSnapshots: () => void;
}

const scopes = {
  current: { zh: '当前用户', en: 'Current user', key: 'HKCU', icon: Person20Regular },
  default: { zh: '新用户模板', en: 'Default profile', key: 'HKU\\.DEFAULT', icon: People20Regular },
  system: { zh: '系统全局', en: 'System', key: 'HKLM', icon: Desktop20Regular },
};

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', gap: '12px', overflowY: 'auto',
    minWidth: 0, fontVariantNumeric: 'tabular-nums',
  },
  toolbar: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
    gap: '8px 12px', flexShrink: 0, padding: '6px 14px',
    borderRadius: tokens.borderRadiusLarge, boxShadow: tokens.shadow2,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 10px' },
  split: {
    display: 'grid', gridTemplateColumns: 'minmax(185px, 22%) minmax(0, 1fr)', gap: '12px',
    flex: 1, minHeight: '280px',
    '@media (max-width: 980px)': { gridTemplateColumns: 'minmax(0,1fr)' },
  },
  groupSidebar: {
    borderRadius: tokens.borderRadiusLarge, boxShadow: tokens.shadow2, backgroundColor: tokens.colorNeutralBackground1,
    minHeight: 0, padding: '8px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '3px',
    '@media (max-width: 980px)': { display: 'none' },
  },
  groupBtn: {
    justifyContent: 'space-between', textAlign: 'left', minWidth: 0, gap: '8px', padding: '8px 11px',
    flexShrink: 0, fontWeight: tokens.fontWeightRegular, overflowWrap: 'anywhere',
    '& > span:first-child': { minWidth: 0, textWrap: 'balance' },
    '& > span:last-child': { flexShrink: 0, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
    '&[aria-pressed="true"]': {
      backgroundColor: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1,
      fontWeight: tokens.fontWeightSemibold,
    },
  },
  picker: {
    display: 'none',
    '@media (max-width: 980px)': { display: 'inline-flex', maxWidth: '100%', minWidth: 0 },
  },
  itemsCard: {
    borderRadius: tokens.borderRadiusLarge, boxShadow: tokens.shadow2, backgroundColor: tokens.colorNeutralBackground1,
    padding: '0 16px', minHeight: 0, minWidth: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column',
  },
  filters: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px',
    padding: '14px 0', borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
  },
  search: { flex: '1 1 230px', minWidth: 0, maxWidth: '320px' },
  count: { color: tokens.colorNeutralForeground2, marginLeft: 'auto' },
  list: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: '170px' },
  row: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
    gap: '8px 16px', padding: '12px 6px', borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
    ':hover': { backgroundColor: tokens.colorNeutralBackground2 },
  },
  details: {
    display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0,
    flex: '1 1 235px', overflowWrap: 'anywhere',
  },
  metadata: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200 },
  warning: {
    display: 'flex', gap: '6px', alignItems: 'flex-start', color: tokens.colorStatusWarningForeground1,
    fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200, overflowWrap: 'anywhere',
  },
  action: { display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto', maxWidth: '100%' },
  enabled: { color: tokens.colorBrandForeground1, fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase200 },
  dropdown: { width: '205px', minWidth: 0, maxWidth: '100%' },
  empty: {
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    gap: '12px', flex: 1, color: tokens.colorNeutralForeground2,
  },
  review: {
    display: 'flex', flexDirection: 'column', gap: '6px', padding: '12px 14px', marginBottom: '10px',
    borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2,
  },
  diff: {
    display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 14px',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2, padding: '10px 4px',
  },
});

export const OptimizationView: React.FC<Props> = ({
  lang,
  groups,
  onGroupsUpdated,
  onSnapshotCreated,
  onJumpToSnapshots,
}) => {
  const styles = useStyles();
  const zh = lang === 'zh';
  const [selectedGroupId, setSelectedGroupId] = useState<string>('ALL');
  const [scope, setScope] = useState<ScopeName>('current');
  const [search, setSearch] = useState('');
  const deferredSearch = React.useDeferredValue(search);
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [presets, setPresets] = useState<OptimizationPreset[]>([]);
  const [pendingBatch, setPendingBatch] = useState<{
    title: string;
    description: string;
    entries: OptimizationProfileEntry[];
  } | null>(null);
  const [batchApplying, setBatchApplying] = useState(false);
  const [notice, setNotice] = useState<{ snap?: RegistrySnapshot; text: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    api
      .getOptPresets()
      .then((res) => setPresets(res.presets))
      .catch(() => {});
  }, []);

  const groupFilters = useMemo(() => {
    const options = groups.map((g) => ({
      id: g.id, label: pickText(g.name, lang), count: g.items.filter((item) => item[scope]).length,
    })).filter((g) => g.count > 0);
    return [{ id: 'ALL', label: zh ? '全部分组' : 'All groups', count: options.reduce((sum, g) => sum + g.count, 0) }, ...options];
  }, [groups, lang, scope, zh]);
  const activeGroup = groupFilters.find((g) => g.id === selectedGroupId) ?? groupFilters[0];

  const visibleItems = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const list: { groupName: string; item: OptimizationGroupStatus['items'][number]; status: ScopeStatus }[] = [];
    for (const group of groups) {
      if (activeGroup.id !== 'ALL' && group.id !== activeGroup.id) continue;
      for (const item of group.items) {
        const status = item[scope];
        if (!status) continue;
        if (onlyEnabled && (status.kind === 'checkbox' ? !status.enabled : status.selected_index === null)) continue;
        if (q && ![item.name.zh, item.name.en, group.name.zh, group.name.en, item.id]
          .some((value) => value.toLowerCase().includes(q))) continue;
        list.push({ groupName: pickText(group.name, lang), item, status });
      }
    }
    return list;
  }, [groups, activeGroup.id, scope, deferredSearch, onlyEnabled, lang]);

  const handleApply = async (itemId: string, val: boolean | number) => {
    setBusyId(itemId);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await api.applyOptimization(itemId, scope, val);
      onGroupsUpdated(res.groups);
      if (res.outcome.snapshot) {
        onSnapshotCreated(res.outcome.snapshot);
        setNotice({
          snap: res.outcome.snapshot,
          text:
            lang === 'zh'
              ? '已应用修改并创建回滚快照。'
              : 'Change applied and rollback snapshot created.',
        });
      }
      if (res.outcome.warnings.length > 0) {
        setErrorMsg(res.outcome.warnings.join(' '));
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const itemLookup = useMemo(() => {
    const map = new Map<string, OptimizationGroupStatus['items'][number]>();
    for (const g of groups) {
      for (const it of g.items) {
        map.set(it.id, it);
      }
    }
    return map;
  }, [groups]);

  const diffPreviewRows = useMemo(() => {
    if (!pendingBatch) return [];
    return pendingBatch.entries
      .map((entry) => {
        const it = itemLookup.get(entry.item_id);
        if (!it) return null;
        const sc = it[entry.scope];
        if (!sc) return null;
        let currentLabel = '—';
        let targetLabel = String(entry.value);
        let changed = true;
        let warning = '';

        if (sc.kind === 'checkbox' && typeof entry.value === 'boolean') {
          currentLabel = sc.enabled
            ? lang === 'zh'
              ? '已开启'
              : 'ON'
            : lang === 'zh'
            ? '未启用'
            : 'OFF';
          targetLabel = entry.value
            ? lang === 'zh'
              ? '开启'
              : 'ON'
            : lang === 'zh'
            ? '关闭'
            : 'OFF';
          changed = sc.enabled !== entry.value;
          warning = pickText(entry.value ? sc.true_warning : sc.false_warning, lang);
        } else if (sc.kind === 'combo' && typeof entry.value === 'number') {
          const curOpt =
            sc.selected_index !== null ? sc.options[sc.selected_index] : undefined;
          const nxtOpt = sc.options[entry.value];
          currentLabel = curOpt ? pickText(curOpt.name, lang) : (zh ? '自定义' : 'Custom');
          targetLabel = nxtOpt ? pickText(nxtOpt.name, lang) : `#${entry.value}`;
          changed = sc.selected_index !== entry.value;
          warning = pickText(nxtOpt?.warning, lang);
        }

        return {
          entry,
          name: pickText(it.name, lang),
          currentLabel,
          targetLabel,
          changed,
          warning,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
  }, [pendingBatch, itemLookup, lang, zh]);
  const changedEntries = diffPreviewRows.filter((row) => row.changed).map((row) => row.entry);

  const handleConfirmBatch = async () => {
    if (!pendingBatch || changedEntries.length === 0) return;
    setBatchApplying(true);
    setErrorMsg(null);
    try {
      const res = await api.applyOptBatch(changedEntries);
      onGroupsUpdated(res.groups);
      setNotice({
        text:
          lang === 'zh'
            ? `已应用 ${res.outcome.applied_count} 项设置，创建 ${res.outcome.snapshots_created} 份注册表快照。`
            : `Applied ${res.outcome.applied_count} settings and created ${res.outcome.snapshots_created} snapshots.`,
      });
      if (res.outcome.warnings.length > 0) {
        setErrorMsg(res.outcome.warnings.join(' '));
      }
      setPendingBatch(null);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBatchApplying(false);
    }
  };

  const handleExportProfile = async () => {
    setErrorMsg(null);
    try {
      const profile = await api.exportOptProfile();
      const blob = new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dismnext_profile_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice({
        text:
          lang === 'zh'
            ? `已将 ${profile.entries.length} 项设置导出为 JSON 配置文件。`
            : `Exported ${profile.entries.length} active optimization settings.`,
      });
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleImportProfileFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setErrorMsg(null);
      const text = await file.text();
      const parsed = JSON.parse(text) as OptimizationProfile;
      if (!Array.isArray(parsed?.entries) || parsed.entries.some((entry) =>
        !entry || typeof entry.item_id !== 'string' || !['current', 'default', 'system'].includes(entry.scope)
        || (typeof entry.value !== 'boolean' && !Number.isInteger(entry.value)))) {
        throw new Error(lang === 'zh' ? '配置文件的 JSON 格式无效' : 'Invalid profile JSON');
      }
      setPendingBatch({
        title: lang === 'zh' ? `导入配置 · ${file.name}` : `Import profile · ${file.name}`,
        description:
          lang === 'zh'
            ? `包含 ${parsed.entries.length} 项配置，本次注册表修改将合并到一份快照中。`
            : `Contains ${parsed.entries.length} entries. Registry changes will share one snapshot.`,
        entries: parsed.entries,
      });
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const busy = busyId !== null || batchApplying;
  const groupLabel = zh ? '优化分组' : 'Setting group';
  return (
    <div className={styles.root}>
      {errorMsg && !pendingBatch && (
        <MessageBar intent="warning">
          <MessageBarBody>{errorMsg}</MessageBarBody>
        </MessageBar>
      )}
      {notice && (
        <MessageBar intent="success">
          <MessageBarBody>
            {notice.text}{' '}
            {notice.snap && (
              <Button appearance="transparent" size="small" onClick={onJumpToSnapshots}>
                {lang === 'zh' ? '查看快照' : 'View Snapshots'}
              </Button>
            )}
          </MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.toolbar}>
        <TabList selectedValue={scope} aria-label={zh ? '应用范围' : 'Scope'} style={{ flexWrap: 'wrap' }}
          onTabSelect={(_, data) => { setScope(data.value as ScopeName); setSelectedGroupId('ALL'); }}>
          {(Object.keys(scopes) as ScopeName[]).map((id) => {
            const Icon = scopes[id].icon;
            return (
              <Tab value={id} key={id} icon={<Icon />} title={scopes[id].key}>
                {scopes[id][lang]}
              </Tab>
            );
          })}
        </TabList>
        <div className={styles.line}>
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <MenuButton appearance="primary" disabled={busy || !presets.length}>
                {zh ? '场景预设' : 'Presets'}
              </MenuButton>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {presets.map((preset) => (
                  <MenuItem key={preset.id} onClick={() => {
                    setErrorMsg(null);
                    setPendingBatch({
                      title: pickText(preset.name, lang),
                      description: pickText(preset.description, lang),
                      entries: preset.entries,
                    });
                  }}>
                    {pickText(preset.name, lang)}
                  </MenuItem>
                ))}
              </MenuList>
            </MenuPopover>
          </Menu>
          <Button appearance="subtle" icon={<ArrowUpload20Regular />} disabled={busy}
            onClick={() => fileInputRef.current?.click()}>
            {zh ? '导入配置' : 'Import profile'}
          </Button>
          <Button appearance="subtle" icon={<ArrowDownload20Regular />} disabled={busy} onClick={handleExportProfile}>
            {zh ? '导出配置' : 'Export profile'}
          </Button>
          <input ref={fileInputRef} type="file" accept=".json,application/json" hidden onChange={handleImportProfileFile} />
        </div>
      </div>

      <div className={styles.split}>
        <div className={styles.groupSidebar} role="group" aria-label={groupLabel}>
          {groupFilters.map((group) => (
            <Button key={group.id} className={styles.groupBtn} appearance="subtle"
              aria-pressed={activeGroup.id === group.id} onClick={() => setSelectedGroupId(group.id)}>
              <span title={group.label}>{group.label.split(/ - |: /)[0]}</span>
              <span className={styles.metadata}>{group.count}</span>
            </Button>
          ))}
        </div>
        <div className={styles.itemsCard}>
          <div className={styles.filters}>
            <Select className={styles.picker} aria-label={groupLabel} value={activeGroup.id}
              onChange={(_, data) => setSelectedGroupId(data.value)}>
              {groupFilters.map((group) => <option key={group.id} value={group.id}>
                {group.label.split(/ - |: /)[0]} ({group.count})
              </option>)}
            </Select>
            <SearchBox className={styles.search} value={search}
              aria-label={zh ? '搜索优化项' : 'Search settings'}
              placeholder={zh ? '搜索名称、分组或编号' : 'Search by name, group or ID'}
              dismiss={{ 'aria-label': zh ? '清空搜索' : 'Clear search' }}
              onChange={(_, data) => {
                if (!search && data.value) setSelectedGroupId('ALL');
                setSearch(data.value);
              }} />
            <Checkbox checked={onlyEnabled} onChange={(_, data) => setOnlyEnabled(data.checked === true)}
              label={zh ? '仅看已启用' : 'Enabled only'} />
            <span role="status" className={styles.count}>
              {zh ? '显示 ' + visibleItems.length + ' / ' + activeGroup.count + ' 项'
                : visibleItems.length + ' of ' + activeGroup.count + ' settings'}
            </span>
          </div>
          <div className={styles.list}>
            {visibleItems.length === 0 ? (
              <div className={styles.empty}>
                <Text>{zh ? '当前筛选下没有匹配的优化项。' : 'No matching settings.'}</Text>
                <Button onClick={() => { setSelectedGroupId('ALL'); setSearch(''); setOnlyEnabled(false); }}>
                  {zh ? '清除搜索与筛选' : 'Reset search and filters'}
                </Button>
              </div>
            ) : (
              <VirtualList key={scope + activeGroup.id + deferredSearch + onlyEnabled}
                rows={visibleItems} getKey={(row) => row.item.id} estimate={72} gap={0}
                label={zh ? '优化项' : 'Optimization settings'} renderRow={({ groupName, item, status }) => {
                  const name = pickText(item.name, lang);
                  const warnings = status.kind === 'checkbox'
                    ? [pickText(status.true_warning, lang), pickText(status.false_warning, lang)].filter(Boolean)
                    : status.options.filter((option) => option.warning).map((option) =>
                      pickText(option.name, lang) + ' · ' + pickText(option.warning, lang));
                  return (
                    <div className={styles.row}>
                      <div className={styles.details}>
                        <div className={styles.line}>
                          <Text weight="semibold">{name}</Text>
                          {item.source === 'win11-modern' && <Badge appearance="tint" color="brand">Win11</Badge>}
                        </div>
                        <span className={styles.metadata}>
                          {activeGroup.id === 'ALL' && groupName.split(/ - |: /)[0] + ' · '}{item.id}
                        </span>
                        {warnings.length > 0 && <div className={styles.warning} role="note">
                          <Warning16Regular style={{ flexShrink: 0, marginTop: 2 }} />
                          <span>{warnings.join(' ')}</span>
                        </div>}
                      </div>
                      <div className={styles.action}>
                        {busyId === item.id && <Spinner size="tiny" />}
                        {status.kind === 'checkbox' ? (
                          <>
                            <span className={status.enabled ? styles.enabled : styles.metadata}>
                              {status.enabled ? (zh ? '已开启' : 'On') : (zh ? '已关闭' : 'Off')}
                            </span>
                            <Switch aria-label={name} checked={status.enabled} disabled={busy}
                              onChange={(_, data) => void handleApply(item.id, data.checked)} />
                          </>
                        ) : (
                          <Dropdown aria-label={name} className={styles.dropdown}
                            value={status.selected_index !== null
                              ? pickText(status.options[status.selected_index]?.name, lang)
                              : (zh ? '自定义或未知' : 'Custom or unknown')}
                            selectedOptions={status.selected_index !== null ? [String(status.selected_index)] : []}
                            disabled={busy} onOptionSelect={(_, data) => {
                              if (data.optionValue !== undefined) void handleApply(item.id, Number(data.optionValue));
                            }}>
                            {status.options.map((option) => (
                              <Option key={option.index} value={String(option.index)}>
                                {pickText(option.name, lang)}
                              </Option>
                            ))}
                          </Dropdown>
                        )}
                      </div>
                    </div>
                  );
                }} />
            )}
          </div>
        </div>
      </div>

      <Dialog open={Boolean(pendingBatch)} onOpenChange={(_, data) => {
        if (!data.open && !batchApplying) setPendingBatch(null);
      }}>
        <DialogSurface style={{ maxWidth: 640 }}>
          <DialogBody>
            <DialogTitle>{pendingBatch?.title}</DialogTitle>
            <DialogContent>
              {errorMsg && <MessageBar intent="error"><MessageBarBody>{errorMsg}</MessageBarBody></MessageBar>}
              <div className={styles.review}>
                <Text>{pendingBatch?.description}</Text>
                <Text weight="semibold">
                  {zh ? '将修改 ' + changedEntries.length + ' 项，应用前会创建注册表回滚快照。'
                    : changedEntries.length + ' changes. A rollback snapshot is created before applying them.'}
                </Text>
                {pendingBatch && pendingBatch.entries.length > diffPreviewRows.length && <Text className={styles.warning}>
                  {zh ? '已排除本机不支持的配置项。' : 'Settings unavailable on this machine are excluded.'}
                </Text>}
              </div>
              {diffPreviewRows.map((row, index) => (
                <div key={row.entry.item_id + row.entry.scope + index} className={styles.diff}>
                  <div className={styles.details}>
                    <Text weight="semibold">{row.name}</Text>
                    <span className={styles.metadata}>{scopes[row.entry.scope][lang]} · {row.entry.item_id}</span>
                    {row.changed && row.warning && <span className={styles.warning}>{row.warning}</span>}
                  </div>
                  {row.changed ? (
                    <Text weight="semibold" style={{ color: tokens.colorBrandForeground1, overflowWrap: 'anywhere' }}>
                      {row.currentLabel} → {row.targetLabel}
                    </Text>
                  ) : (
                    <span className={styles.metadata}>{row.currentLabel} · {zh ? '无需修改' : 'No change'}</span>
                  )}
                </div>
              ))}
            </DialogContent>
            <DialogActions>
              <Button disabled={batchApplying} onClick={() => setPendingBatch(null)}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button appearance="primary" disabled={busy || changedEntries.length === 0} onClick={handleConfirmBatch}>
                {batchApplying && <Spinner size="tiny" />}
                {zh ? '确认并批量应用' : 'Apply changes'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
