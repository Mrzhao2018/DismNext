import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DiskAdviceResult, DiskTreeNode, Lang } from '../api';
import { DiskAdvice, preventsDirectRecycle, useDiskAdvice } from './DiskAdvice';

const actions = { onOpenManager: vi.fn(), onOpenRule: vi.fn() };
const render = (item: DiskAdviceResult, lang: Lang = 'zh') =>
  renderToStaticMarkup(<DiskAdvice {...actions} item={item} lang={lang} />);

function Selected({ node }: { node: DiskTreeNode }) {
  const advice = useDiskAdvice(node, true);
  return <DiskAdvice {...actions} item={advice} lang="zh" />;
}

describe('disk path guidance', () => {
  it('never queries aggregate rows and leaves previous actions out of a new selection', () => {
    const node: DiskTreeNode = {
      name: 'Other', path: 'C:\\Other', is_aggregate: true, is_dir: true, is_cache_hint: true,
      aggregate_count: 2, size_bytes: 32, file_count: 2, dir_count: 1, ext: null, children: [],
    };
    expect(renderToStaticMarkup(<Selected node={node} />)).toBe('');
    const pending = renderToStaticMarkup(<Selected node={{ ...node, is_aggregate: false }} />);
    expect(pending).toContain('正在核对路径');
    expect(pending).not.toContain('<button');
  });

  it('only blocks direct recycling for locations already protected by the backend', () => {
    expect(preventsDirectRecycle({ kind: 'installer' })).toBe(true);
    expect(preventsDirectRecycle({ kind: 'protected' })).toBe(true);
    expect(preventsDirectRecycle({ kind: 'windows_apps', package_name: null })).toBe(true);
    for (const kind of ['pending', 'error', 'installed', 'windows', 'unknown'] as const) {
      expect(preventsDirectRecycle({ kind })).toBe(false);
    }
    expect(preventsDirectRecycle({ kind: 'component', label: '.NET' })).toBe(false);
  });

  it('identifies protected and unknown locations without any cleanup action', () => {
    for (const kind of ['installer', 'windows', 'protected', 'installed', 'unknown'] as const) {
      expect(render({ kind })).not.toContain('<button');
    }
    expect(render({ kind: 'installer' })).toContain('请保留');
    expect(render({ kind: 'unknown' }, 'en')).toContain('Unknown owner');
  });

  it('offers a rule preview or a read-only management destination, never automatic selection', () => {
    const rule = render({ kind: 'rule', id: 'cache', name: { zh: '应用缓存', en: 'App cache' } });
    expect(rule).toContain('预览 · 应用缓存');
    expect(rule).toContain('仅按路径匹配');
    expect(render({ kind: 'windows_apps', package_name: 'Example.Tool' })).toContain('查看 WindowsApps');
    expect(render({ kind: 'package_data', package_name: null })).toContain('用户数据');
    expect(render({ kind: 'component', label: '.NET' }, 'en')).toContain('Developer components');
    expect(actions.onOpenRule).not.toHaveBeenCalled();
    expect(actions.onOpenManager).not.toHaveBeenCalled();
  });
});
