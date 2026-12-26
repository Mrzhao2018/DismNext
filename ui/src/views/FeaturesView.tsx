import { useMaintenance } from '../MaintenanceJobs';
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
  Checkbox,
  SearchBox,
  MessageBar,
  MessageBarBody,
  Spinner,
  Switch,
  Select,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular,
  Desktop20Regular,
  Globe20Regular,
  Print20Regular,
  Server20Regular,
  ShieldLock20Regular,
  WindowDevTools20Regular,
} from '@fluentui/react-icons';
import { FeatureCategory, Lang, WindowsFeatureInfo, api, pickText } from '../api';

interface Props {
  lang: Lang;
  isAdmin: boolean;
}

const categoryLabels = {
  all: { zh: '全部', en: 'All' },
  virtualization: { zh: '虚拟化与 WSL', en: 'Virtualization' },
  developer: { zh: '开发组件', en: 'Developer' },
  security_ai: { zh: '安全与 AI', en: 'Security & AI' },
  network_smb: { zh: '网络共享', en: 'Network' },
  print_media: { zh: '打印与传统功能', en: 'Print & legacy' },
  iis_web: { zh: 'IIS 与 WCF', en: 'IIS & WCF' },
};
const categories = Object.keys(categoryLabels) as (keyof typeof categoryLabels)[];
const categoryIcons = {
  virtualization: Desktop20Regular, developer: WindowDevTools20Regular, security_ai: ShieldLock20Regular,
  network_smb: Globe20Regular, print_media: Print20Regular, iis_web: Server20Regular,
};

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', gap: '12px', minWidth: 0, overflowY: 'auto',
  },
  card: {
    flex: 1, minHeight: '270px', display: 'flex', flexDirection: 'column', minWidth: 0,
    padding: '0 16px', borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow2,
    '@media (max-width: 840px)': { paddingInline: '10px' },
  },
  toolbar: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 14px', padding: '14px 0 10px',
  },
  search: { minWidth: 0, width: '100%', maxWidth: '330px', flex: '1 1 225px' },
  count: { color: tokens.colorNeutralForeground2, marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' },
  filters: {
    display: 'flex', flexWrap: 'wrap', gap: '4px', paddingBottom: '12px',
    '@media (max-width: 1050px)': { display: 'none' },
  },
  filter: {
    minWidth: 0, fontSize: tokens.fontSizeBase200,
    '&[aria-pressed="true"]': { backgroundColor: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1 },
  },
  select: { display: 'none', '@media (max-width: 1050px)': { display: 'inline-flex', marginBottom: '12px', alignSelf: 'flex-start' } },
  list: {
    flex: 1, minHeight: '145px', overflowY: 'auto', borderTop: '1px solid ' + tokens.colorNeutralStroke2,
  },
  row: {
    display: 'grid', gridTemplateColumns: '36px minmax(0,1fr) auto', gap: '8px 14px', alignItems: 'center',
    padding: '14px 8px', borderBottom: '1px solid ' + tokens.colorNeutralStroke2, overflowWrap: 'anywhere',
    ':hover': { backgroundColor: tokens.colorNeutralBackground2 },
    '@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0,1fr) auto', paddingInline: '4px' },
    '@media (max-width: 560px)': { gridTemplateColumns: 'minmax(0,1fr)' },
  },
  icon: {
    display: 'grid', placeItems: 'center', width: '36px', height: '36px',
    color: tokens.colorNeutralForeground2, backgroundColor: tokens.colorNeutralBackground3,
    borderRadius: tokens.borderRadiusMedium,
    '&[data-enabled="true"]': { color: tokens.colorBrandForeground1, backgroundColor: tokens.colorBrandBackground2 },
    '@media (max-width: 900px)': { display: 'none' },
  },
  body: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 },
  title: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '5px 10px' },
  identifier: { color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, userSelect: 'text' },
  description: { color: tokens.colorNeutralForeground2 },
  toggle: {
    display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px',
    whiteSpace: 'nowrap', fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2,
    '&[data-enabled="true"]': { color: tokens.colorBrandForeground1, fontWeight: tokens.fontWeightSemibold },
  },
  empty: {
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    gap: '12px', minHeight: '145px', paddingBlock: '12px', color: tokens.colorNeutralForeground2,
  },
  review: {
    display: 'flex', flexDirection: 'column', gap: '8px', overflowWrap: 'anywhere', marginBottom: '14px',
    backgroundColor: tokens.colorNeutralBackground2, padding: '14px', borderRadius: tokens.borderRadiusMedium,
  },
});

export const FeaturesView: React.FC<Props> = ({ lang, isAdmin }) => {
  const { active: activeMaintenance, run: runMaintenance } = useMaintenance();
  const styles = useStyles();
  const zh = lang === 'zh';
  const [features, setFeatures] = useState<WindowsFeatureInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [catFilter, setCatFilter] = useState<'all' | FeatureCategory>('all');
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [search, setSearch] = useState('');
  const deferredSearch = React.useDeferredValue(search);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [pendingToggle, setPendingToggle] = useState<{
    feat: WindowsFeatureInfo;
    nextEnabled: boolean;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.getFeatures();
      setFeatures(res.features);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const counts = useMemo(() => {
    const map = { all: features.length, enabled: 0, virtualization: 0, developer: 0, security_ai: 0,
      network_smb: 0, print_media: 0, iis_web: 0 };
    features.forEach((feature) => {
      map[feature.category]++;
      if (feature.enabled) map.enabled++;
    });
    return map;
  }, [features]);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return features.filter((f) => {
      if (catFilter !== 'all' && f.category !== catFilter) return false;
      if (onlyEnabled && !f.enabled) return false;
      if (!q) return true;
      return (
        f.name.toLowerCase().includes(q) ||
        f.display_name.zh.toLowerCase().includes(q) ||
        f.display_name.en.toLowerCase().includes(q) ||
        f.description.zh.toLowerCase().includes(q) ||
        f.description.en.toLowerCase().includes(q)
      );
    });
  }, [features, catFilter, onlyEnabled, deferredSearch]);

  const blocked = !isAdmin || busyName !== null || activeMaintenance || loading;
  const handleToggle = async (feat: WindowsFeatureInfo, nextEnabled: boolean) => {
    if (blocked || !features.includes(feat) || feat.enabled === nextEnabled) return;
    setPendingToggle(null);
    setBusyName(feat.name);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await runMaintenance({ kind: 'feature', name: feat.name, enabled: nextEnabled }, pickText(feat.display_name, lang));
      if (!res) return;
      setFeatures(res.features);
      setNotice(
        lang === 'zh'
          ? `${pickText(feat.display_name, lang)} 已设置为${nextEnabled ? '开启' : '关闭'}${res.outcome.restart_required ? '（需要重启 Windows 后完全生效）' : ''}。`
          : `${feat.name} ${nextEnabled ? 'enabled' : 'disabled'}${res.outcome.restart_required ? ' (restart required)' : ''}.`
      );
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusyName(null);
    }
  };

  const requestToggle = (feat: WindowsFeatureInfo, nextEnabled: boolean) => {
    if (blocked) return;
    if (feat.high_impact) {
      setPendingToggle({ feat, nextEnabled });
    } else {
      void handleToggle(feat, nextEnabled);
    }
  };

  const filterTitle = zh ? '功能类别' : 'Feature category';
  const changing = pendingToggle?.nextEnabled ? (zh ? '开启' : 'Enable') : (zh ? '关闭' : 'Disable');

  return (
    <div className={styles.root}>
      {!isAdmin && (
        <MessageBar intent="info">
          <MessageBarBody>
            {zh ? '当前为只读模式。要修改功能，请在右上角的权限菜单中选择“以管理员身份重新启动”。'
              : 'Read-only mode. Choose “Restart as administrator” in the permissions menu to make changes.'}
          </MessageBarBody>
        </MessageBar>
      )}
      {errorMsg && <MessageBar intent="error"><MessageBarBody>{errorMsg}</MessageBarBody></MessageBar>}
      {notice && <MessageBar intent="success"><MessageBarBody>{notice}</MessageBarBody></MessageBar>}

      <div className={styles.card}>
        <div className={styles.toolbar}>
          <SearchBox className={styles.search} aria-label={zh ? '搜索可选功能' : 'Search Windows features'}
            placeholder={zh ? '搜索功能名称或描述，如 WSL' : 'Search by name or description'}
            dismiss={{ 'aria-label': zh ? '清空搜索' : 'Clear search' }}
            value={search} onChange={(_, data) => setSearch(data.value)} />
          <Checkbox checked={onlyEnabled} onChange={(_, data) => setOnlyEnabled(data.checked === true)}
            label={(zh ? '仅看已启用' : 'Enabled only') + ' (' + counts.enabled + ')'} />
          <span role="status" className={styles.count}>
            {!loading && (zh ? '显示 ' + filtered.length + ' / ' + counts.all + ' 项'
              : filtered.length + ' of ' + counts.all + ' features')}
          </span>
          <Button appearance="subtle" icon={<ArrowClockwise20Regular />} onClick={load}
            disabled={loading || busyName !== null}>
            {zh ? '刷新' : 'Refresh'}
          </Button>
        </div>
        <div className={styles.filters} role="group" aria-label={filterTitle}>
          {categories.map((id) => (
            <Button key={id} appearance="subtle" className={styles.filter}
              aria-pressed={catFilter === id} onClick={() => setCatFilter(id)}>
              {categoryLabels[id][lang]} {counts[id]}
            </Button>
          ))}
        </div>
        <Select className={styles.select} aria-label={filterTitle} value={catFilter}
          onChange={(_, data) => setCatFilter(data.value as keyof typeof categoryLabels)}>
          {categories.map((id) => <option key={id} value={id}>{categoryLabels[id][lang]} {counts[id]}</option>)}
        </Select>
        <div className={styles.list} key={catFilter + deferredSearch + onlyEnabled}>
          {loading ? (
            <div className={styles.empty}>
              <Spinner label={zh ? '正在读取可选功能…' : 'Loading Windows features…'} />
            </div>
          ) : filtered.length === 0 ? (
            <div className={styles.empty}>
              <Text>{zh ? '没有匹配的 Windows 可选功能。' : 'No matching Windows features.'}</Text>
              {(search || onlyEnabled || catFilter !== 'all') && <Button
                onClick={() => { setSearch(''); setOnlyEnabled(false); setCatFilter('all'); }}>
                {zh ? '清除搜索与筛选' : 'Reset search and filters'}
              </Button>}
            </div>
          ) : filtered.map((feat) => {
            const Icon = categoryIcons[feat.category];
            const name = pickText(feat.display_name, lang);
            const description = pickText(feat.description, lang);
            return (
              <div key={feat.name} className={styles.row}>
                <div className={styles.icon} data-enabled={feat.enabled} title={categoryLabels[feat.category][lang]}>
                  <Icon />
                </div>
                <div className={styles.body}>
                  <div className={styles.title}>
                    <Text weight="semibold">{name}</Text>
                    {feat.high_impact && <Badge appearance="tint" color="warning">
                      {zh ? '高影响' : 'High impact'}
                    </Badge>}
                    {name !== feat.name && <span className={styles.identifier}>{feat.name}</span>}
                  </div>
                  {description && <Text size={200} className={styles.description}>{description}</Text>}
                </div>
                <div className={styles.toggle} data-enabled={feat.enabled}>
                  {busyName === feat.name ? <Spinner size="tiny" />
                    : feat.enabled ? (zh ? '已开启' : 'Enabled') : (zh ? '已关闭' : 'Disabled')}
                  <Switch aria-label={name} checked={feat.enabled} disabled={blocked}
                    onChange={(_, data) => requestToggle(feat, data.checked)} />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <Dialog open={Boolean(pendingToggle)} onOpenChange={(_, data) => { if (!data.open) setPendingToggle(null); }}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{zh ? '确认' + changing + '此功能？' : changing + ' this Windows feature?'}</DialogTitle>
            <DialogContent>
              {pendingToggle && <>
                <div className={styles.review}>
                  <Text weight="semibold" size={400}>{pickText(pendingToggle.feat.display_name, lang)}</Text>
                  <span className={styles.identifier}>{pendingToggle.feat.name}</span>
                  <Text>{pickText(pendingToggle.feat.description, lang)}</Text>
                </div>
                <MessageBar intent="warning">
                  <MessageBarBody>
                    {pendingToggle.nextEnabled
                      ? (zh ? 'Windows 可能同时启用所需组件，完成后可能需要重启。'
                        : 'Windows may also enable required components. A restart may be needed.')
                      : (zh ? '依赖此功能的应用可能无法启动，完成后可能需要重启。'
                        : 'Apps that depend on this feature may stop working. A restart may be needed.')}
                  </MessageBarBody>
                </MessageBar>
              </>}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setPendingToggle(null)}>{zh ? '取消' : 'Cancel'}</Button>
              <Button appearance="primary" disabled={blocked || !pendingToggle || !features.includes(pendingToggle.feat)}
                onClick={() => { if (pendingToggle) void handleToggle(pendingToggle.feat, pendingToggle.nextEnabled); }}>
                {zh ? '确认' + changing : changing}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
