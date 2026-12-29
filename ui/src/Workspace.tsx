import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Button, Dialog, DialogBody, DialogContent, DialogSurface, DialogTitle,
  DialogTrigger, Input, Tooltip,
} from '@fluentui/react-components';
import {
  AppsRegular, ArrowRightRegular, BroomRegular, CheckmarkRegular,
  ChevronDownRegular, ChevronRightRegular, DataPieRegular, DataBarHorizontalRegular, DeveloperBoardRegular,
  DismissRegular, HistoryRegular, HardDriveRegular, HomeRegular, NavigationRegular, PanelLeftRegular,
  PuzzlePieceRegular, RocketRegular, SearchRegular, SettingsRegular,
  ShieldCheckmarkRegular, ShieldPersonRegular, SlideTextRegular, ToolboxRegular,
  WeatherMoonRegular, WeatherSunnyRegular,
} from '@fluentui/react-icons';
import { type Lang, type SysInfoPayload, formatBytes } from './api';
import { navigationLabel } from './i18n';
import { destinations, sections, type Destination } from './navigation';
import type { DashboardTargetTab } from './views/DashboardView';
import { textSizes, type TextSize } from './theme';
import './workspace.css';

const icons = {
  dashboard: HomeRegular, cleanup: BroomRegular, diskmap: DataPieRegular, appspace: DataBarHorizontalRegular,
  systemspace: HardDriveRegular,
  startup: RocketRegular, appx: AppsRegular, drivers: DeveloperBoardRegular,
  features: PuzzlePieceRegular, optimize: SettingsRegular, snapshots: HistoryRegular,
  rescue: ToolboxRegular,
};

function BrandMark() {
  return <svg className="dn-mark" viewBox="0 0 40 40" aria-hidden="true">
    <defs>
      <linearGradient id="markFront" x1="0" y1="0.2" x2="0.9" y2="0.9">
        <stop stopColor="#9385ff" /><stop offset=".48" stopColor="#6657f6" /><stop offset="1" stopColor="#4648c9" />
      </linearGradient>
      <linearGradient id="markBack" x1="0" y1="0" x2="1" y2="1">
        <stop stopColor="#6cdff9" /><stop offset="1" stopColor="#6082ff" />
      </linearGradient>
    </defs>
    <path d="M3 6a4 4 0 0 1 4-4h12a18 18 0 0 1 0 36H7a4 4 0 0 1-4-4v-7h16a7 7 0 0 0 0-14H3Z" fill="url(#markFront)" />
    <path d="M3 11.5v12.4l10.8-6.2Z" fill="url(#markBack)"/>
    <path d="M3 26.95h16c8.1 0 14-4.4 17.9-9.3A18 18 0 0 1 19 38H7a4 4 0 0 1-4-4Z" fill="#4236c2" opacity=".29"/>
  </svg>;
}

interface Props {
  lang: Lang;
  tab: DashboardTargetTab;
  navigate: (target: Destination) => void;
  onLanguage: () => void;
  dark: boolean;
  onToggleTheme: () => void;
  size: TextSize;
  onSize: (size: TextSize) => void;
  payload: SysInfoPayload | null;
  snapshots: number | null;
  onElevate: () => void;
  elevating: boolean;
  relaunching: boolean;
  error: string | null;
  children: ReactNode;
}

type Panel = 'search' | 'settings' | 'system' | 'menu';

function SearchTools({ lang, go }: { lang: Lang; go: Props['navigate'] }) {
  const zh = lang === 'zh';
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const items = destinations(lang, query);
  const selected = items[active];
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Let the modal initialize its focus trap before targeting the search box.
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, query]);
  return <>
    <Input ref={input} className="dn-search-input" size="large" contentBefore={<SearchRegular />}
      placeholder={zh ? '搜索功能，如查重、应用、SDK…' : 'Find a tool, e.g. duplicates, apps, SDK…'}
      role="combobox" aria-label={zh ? '搜索功能' : 'Find tools'} aria-expanded
      aria-controls="dn-tools" aria-autocomplete="list"
      aria-activedescendant={selected && 'dn-tool-' + selected.id}
      value={query} onChange={(_, { value }) => {setQuery(value); setActive(0);}}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !items.length) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setActive((active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
        }
        if (event.key === 'Enter' && selected) { event.preventDefault(); go(selected.id); }
      }} />
    <div ref={list} id="dn-tools" role="listbox" aria-label={zh ? '功能列表' : 'Tools'} className="dn-results">
      {items.map(({ id, page, name }, index) => {
        const Icon = icons[page];
        return <button key={id} id={'dn-tool-' + id} role="option" aria-selected={active === index}
          tabIndex={-1} onClick={() => go(id)}>
          <Icon />{name}
          <small>{page !== id && navigationLabel(page, lang)}</small>
          <ArrowRightRegular />
        </button>;
      })}
    </div>
    {!items.length && <p role="status">{zh ? '没有匹配的功能，试试更短的关键词。' : 'No matching tools. Try a shorter search.'}</p>}
    <div className="dn-search-help">{zh ? '↑ ↓ 选择　 Enter 打开　 Esc 关闭' : '↑ ↓ Select　 Enter Open　 Esc Close'}</div>
  </>;
}

export function Workspace({ lang, tab, navigate, onLanguage, dark, onToggleTheme, size, onSize, payload,
  snapshots, onElevate, elevating, relaunching, error, children }: Props) {
  const zh = lang === 'zh';
  const sys = payload?.system;
  const [panel, setPanel] = useState<Panel | null>(null);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('dismnext-sidebar') === 'compact'; } catch { return false; }
  });
  const titles = {
    search: zh ? '搜索功能' : 'Find a tool', menu: zh ? '导航' : 'Navigation',
    settings: zh ? '界面设置' : 'Appearance', system: zh ? '系统信息与权限' : 'System & permissions',
  };
  const themeLabel = dark ? zh ? '切换到浅色' : 'Light mode' : zh ? '切换到深色' : 'Dark mode';
  const permission = sys?.is_admin ? (zh ? '管理员' : 'Administrator') : (zh ? '标准用户' : 'Standard user');
  const foldLabel = collapsed ? (zh ? '展开导航' : 'Expand sidebar') : (zh ? '收起导航' : 'Collapse sidebar');
  const go = (target: Destination) => {
    setPanel(null);
    navigate(target);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.repeat || e.altKey || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      if (panel === 'search') setPanel(null);
      else if (!panel && !document.querySelector('[role="dialog"],[role="alertdialog"]')) setPanel('search');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel]);
  useEffect(() => {
    document.documentElement.lang = zh ? 'zh-CN' : 'en';
    document.title = navigationLabel(tab, lang) + ' · DismNext';
  }, [zh, tab, lang]);

  const navigation = <nav aria-label={titles.menu} className="dn-menu">
    {sections.map((section) => <div key={section.tabs[0]} className="dn-menu-section">
      {section[lang] && <div className="dn-group-title">{section[lang]}</div>}
      {section.tabs.map((key) => {
        const Icon = icons[key];
        const label = navigationLabel(key, lang);
        return <button type="button" key={key} className="dn-link" title={label} aria-label={label}
          aria-current={tab === key ? 'page' : undefined} onClick={() => go(key)}>
          <Icon /><span>{label}</span>
          {key === 'snapshots' && !!snapshots && <small>{snapshots}</small>}
        </button>;
      })}
    </div>)}
  </nav>;
  const settings = <button className="dn-link dn-settings" title={titles.settings} aria-label={titles.settings}
    onClick={() => setPanel('settings')}><SlideTextRegular /><span>{titles.settings}</span>
    <ChevronRightRegular className="dn-next" /></button>;
  const system = sys && <button className="dn-system" title={titles.system} aria-label={titles.system}
    onClick={() => setPanel('system')}>
    <svg aria-hidden viewBox="0 0 24 24"><path fill="currentColor" d="M1 1h10.4v10.4H1zm11.6 0H23v10.4H12.6zM1 12.6h10.4V23H1zm11.6 0H23V23H12.6z" /></svg>
    <span>Windows {sys.product_name.match(/Windows (\d+)/)?.[1] ?? ''}<small>{sys.display_version} · {sys.arch}</small></span>
    <ChevronRightRegular className="dn-next" />
  </button>;
  return <div className="dn-app" data-compact={collapsed} data-dark={dark}>
    <aside className="dn-sidebar">
      <div className="dn-brand">
        <button onClick={() => go('dashboard')} title="DismNext"><BrandMark /><span>DismNext</span></button>
        <Tooltip content={foldLabel} relationship="label">
          <button className="dn-icon-btn dn-fold" aria-label={foldLabel} onClick={() => {
            try { localStorage.setItem('dismnext-sidebar', collapsed ? 'full' : 'compact'); } catch { /* session only */ }
            setCollapsed(!collapsed);
          }}><PanelLeftRegular /></button>
        </Tooltip>
      </div>
      {navigation}
      <div className="dn-foot">{settings}{system}</div>
    </aside>
    <main className="dn-main">
      <header className="dn-header">
        <button className="dn-icon-btn dn-mobile" aria-label={titles.menu} onClick={() => setPanel('menu')}><NavigationRegular /></button>
        <h1>{navigationLabel(tab, lang)}</h1>
        <button className="dn-find" aria-label={titles.search} aria-keyshortcuts="Control+k" onClick={() => setPanel('search')}>
          <SearchRegular /><span>{titles.search}</span><kbd>Ctrl K</kbd>
        </button>
        <Tooltip content={themeLabel} relationship="label">
          <button className="dn-icon-btn" aria-label={themeLabel} onClick={onToggleTheme}>
            {dark ? <WeatherSunnyRegular /> : <WeatherMoonRegular />}
          </button>
        </Tooltip>
        {sys && <button className="dn-user" aria-label={permission} title={titles.system} onClick={() => setPanel('system')}>
          {sys.is_admin ? <ShieldCheckmarkRegular /> : <ShieldPersonRegular />}
          <span>{permission}</span><ChevronDownRegular />
        </button>}
      </header>
      <section className="dn-workspace">{children}</section>
    </main>
    <Dialog open={panel !== null} onOpenChange={(_, data) => { if (!data.open) setPanel(null); }}>
      <DialogSurface className="dn-dialog" style={{ maxWidth: panel === 'menu' ? 350 : 540 }}>
        <DialogBody>
          <DialogTitle action={<DialogTrigger disableButtonEnhancement>
            <Button appearance="subtle" icon={<DismissRegular />} aria-label={zh ? '关闭' : 'Close'} />
          </DialogTrigger>}>{panel && titles[panel]}</DialogTitle>
          <DialogContent>
            {panel === 'search' && <SearchTools lang={lang} go={go} />}
            {panel === 'menu' && <div className="dn-small-nav">{navigation}{settings}{system}</div>}
            {panel === 'settings' && <div className="dn-options">
              <div className="dn-setting"><strong>{zh ? '语言' : 'Language'}</strong>
                <div className="dn-choices" role="group" aria-label={zh ? '界面语言' : 'Language'}>
                  <button aria-pressed={zh} onClick={() => !zh && onLanguage()}>简体中文</button>
                  <button aria-pressed={!zh} onClick={() => zh && onLanguage()}>English</button>
                </div>
              </div>
              <div className="dn-setting"><strong>{zh ? '主题' : 'Theme'}</strong>
                <div className="dn-choices" role="group" aria-label={zh ? '选择主题' : 'Theme'}>
                  <button aria-pressed={!dark} onClick={() => dark && onToggleTheme()}><WeatherSunnyRegular />{zh ? '浅色' : 'Light'}</button>
                  <button aria-pressed={dark} onClick={() => !dark && onToggleTheme()}><WeatherMoonRegular />{zh ? '深色' : 'Dark'}</button>
                </div>
              </div>
              <div className="dn-setting"><strong>{zh ? '文字大小' : 'Text size'}</strong>
                <div className="dn-choices" role="group" aria-label={zh ? '选择文字大小' : 'Text size'}>
                  {textSizes.map((value, i) => <button key={value} aria-pressed={size === value} onClick={() => onSize(value)}>
                    {size === value && <CheckmarkRegular/>}{(zh ? ['标准', '大', '特大'] : ['Default', 'Large', 'Larger'])[i]}
                  </button>)}
                </div>
              </div>
              <div className="dn-sample">
                <strong>{zh ? '系统盘可用空间' : 'Free disk space'} · {sys ? formatBytes(sys.system_disk.free_bytes) : '—'}</strong>
                <div>{zh ? '调整文字大小后，正文和辅助说明会同步变化。' : 'Body text and descriptions scale together.'}</div>
              </div>
            </div>}
            {panel === 'system' && sys && <div className="dn-options">
              <div className="dn-setting"><span>{zh ? '系统版本' : 'Edition'}</span><strong>{sys.product_name} {sys.display_version}</strong></div>
              <div className="dn-setting"><span>{zh ? '内部版本' : 'Build'}</span><strong>{sys.build}.{sys.ubr} · {sys.arch}</strong></div>
              <div className="dn-setting"><span>{zh ? '规则库基线' : 'Base catalog'}</span><strong>{payload.catalog.base_version}</strong></div>
              <div className="dn-setting"><span>{zh ? '当前权限' : 'Access'}</span><strong>{permission}</strong></div>
              {!sys.is_admin && <>
                <p>{zh ? '当前可以扫描和查看结果。部分系统操作需要以管理员身份重新启动，请先完成手上的任务。'
                  : 'You can scan and review results now. Finish any active tasks before restarting with administrator access.'}</p>
                <Button appearance="primary" icon={<ShieldCheckmarkRegular />} disabled={elevating || relaunching} onClick={onElevate}>
                  {elevating ? zh ? '正在请求权限…' : 'Requesting access…' : zh ? '以管理员身份重新启动' : 'Restart as administrator'}
                </Button>
              </>}
              {relaunching && <span role="status">{zh ? '请在新打开的管理员窗口中继续。' : 'Continue in the new administrator window.'}</span>}
              {error && <span role="alert">{error}</span>}
            </div>}
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  </div>;
}
