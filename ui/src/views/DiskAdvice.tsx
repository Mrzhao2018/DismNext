import { useEffect, useState } from 'react';
import { Button, Text, tokens } from '@fluentui/react-components';
import { ArrowRight16Regular } from '@fluentui/react-icons';
import { api, pickText, type DiskAdviceResult, type DiskTreeNode, type Lang } from '../api';

interface Actions {
  lang: Lang;
  onOpenRule: (id: string) => void;
  onOpenManager?: (section: 'windows_apps' | 'components') => void;
}

export type Advice = DiskAdviceResult | { kind: 'error' | 'pending' };

export function preventsDirectRecycle(item: Advice | null): boolean {
  // Only disable a target already protected by the backend. Other hints are
  // informational, and every actual recycle operation still requires review.
  return item?.kind === 'protected' || item?.kind === 'installer' || item?.kind === 'windows_apps';
}

function guidance(item: Advice, zh: boolean): [string, string] {
  switch (item.kind) {
    case 'installer':
      return ['Windows Installer', zh ? '受保护。安装包可能用于修复、更新或卸载软件，请保留。'
        : 'Protected. Keep these packages for repairs, updates and uninstalls.'];
    case 'protected':
      return zh ? ['受保护位置', '此位置不能直接移入回收站。'] : ['Protected location', 'This location cannot be recycled directly.'];
    case 'windows':
      return zh ? ['Windows 系统目录', '请通过系统维护工具管理，避免直接移除。']
        : ['Windows folder', 'Use system maintenance tools instead of removing files directly.'];
    case 'installed':
      return zh ? ['软件安装目录', '请先核对所属软件，使用对应的卸载程序。']
        : ['Installation folder', 'Identify the application and use its uninstaller.'];
    case 'component':
      return [item.label, zh ? '开发组件目录。请先核对版本及项目依赖。'
        : 'Developer component folder. Check versions and project dependencies first.'];
    case 'windows_apps':
      return [item.package_name || 'WindowsApps', zh ? '受保护的应用安装目录。请核对注册状态和依赖。'
        : 'Protected app folder. Check registration and dependencies.'];
    case 'package_data':
      return [item.package_name || (zh ? '应用用户数据' : 'App data'), zh ? '用户数据可能由多个版本共用，请先核对用途。'
        : 'App versions may share user data. Verify its purpose first.'];
    case 'rule':
      return [zh ? '相关清理规则' : 'Related rule', zh ? '仅按路径匹配，具体文件以预览为准。'
        : 'Path match only. Preview the rule to check individual files.'];
    case 'pending':
      return ['', zh ? '正在核对路径…' : 'Checking path…'];
    case 'error':
      return ['', zh ? '暂时无法核对路径，请稍后重试。' : 'Could not check this path. Try again later.'];
    default:
      return zh ? ['归属未确认', '请先核对文件用途。'] : ['Unknown owner', 'Check what the files are used for first.'];
  }
}

export function DiskAdvice({ item, lang, onOpenRule, onOpenManager }: Actions & { item: Advice | null }) {
  if (!item) return null;
  const zh = lang === 'zh';
  const [title, note] = guidance(item, zh);
  const manager = item.kind === 'component' ? 'components'
    : item.kind === 'windows_apps' || item.kind === 'package_data' ? 'windows_apps' : null;
  return (
    <div style={{ display: 'flex', flexBasis: '100%', flexWrap: 'wrap', gap: '4px 10px',
      alignItems: 'center', minWidth: 0, minHeight: 26, overflowWrap: 'anywhere' }}>
      {title && <Text weight="semibold">{title}</Text>}
      <Text size={200} style={{ color: tokens.colorNeutralForeground2 }}>{note}</Text>
      {item.kind === 'rule' && (
        <Button size="small" appearance="transparent" icon={<ArrowRight16Regular />} iconPosition="after"
          onClick={() => onOpenRule(item.id)}>
          {zh ? '预览' : 'Preview'} · {pickText(item.name, lang) || item.id}
        </Button>
      )}
      {manager && onOpenManager && (
        <Button size="small" appearance="transparent" icon={<ArrowRight16Regular />} iconPosition="after"
          onClick={() => onOpenManager(manager)}>
          {manager === 'components' ? (zh ? '查看开发组件' : 'Developer components')
            : (zh ? '查看 WindowsApps' : 'Open WindowsApps')}
        </Button>
      )}
    </div>
  );
}

export function useDiskAdvice(node: DiskTreeNode | null, visible: boolean): Advice | null {
  const path = visible && node && !node.is_aggregate ? node.path : null;
  const [result, setResult] = useState<{ path: string; item: Advice } | null>(null);
  useEffect(() => {
    if (!path) {
      setResult(null);
      return;
    }
    // Keyboard navigation can cross many rows before the selection settles.
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
      void api.getDiskAdvice(path, signal).then(
        (item) => { if (!controller.signal.aborted) setResult({ path, item }); },
        () => { if (!controller.signal.aborted) setResult({ path, item: { kind: 'error' } }); },
      );
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [path]);
  if (!path) return null;
  // A new selection must never briefly expose the previous path's actions.
  return result?.path === path ? result.item : { kind: 'pending' };
}
