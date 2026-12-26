import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { PackageInventoryItem } from '../api';
import { PackageInventoryButton, PackageInventoryList } from './PackageInventoryButton';

const older: PackageInventoryItem = {
  kind: 'codex_runtime', path: 'C:\\cache\\runtime.msix', file_count: 1, size_bytes: 50,
  package_version: '1.0.0.0', installed_version: '2.0.0.0', status: 'older', modified_unix: null,
};

it('displays even older packages as read-only and separates a partial inventory from cleanup totals', () => {
  const update: PackageInventoryItem = {
    ...older, kind: 'codex_update', path: 'C:\\cache\\prepared.msix',
    package_version: null, installed_version: null, status: 'pending', size_bytes: 70,
  };
  const inventory = { items: [older, update], partial: true };
  const html = renderToStaticMarkup(<PackageInventoryList lang="zh" inventory={inventory} />);
  expect(html).toContain('120 B，不计入可清理空间');
  expect(html).toContain('清单不完整');
  expect(html).toContain('早于已安装版本');
  expect(html).toContain('更新已暂存');
  expect(html).toContain(older.path);
  expect(html).toContain(update.path);
  expect(html).not.toMatch(/<button|<input|role="checkbox"/);
});

it('distinguishes pending, unavailable and empty inventories', () => {
  const pending = renderToStaticMarkup(<PackageInventoryButton lang="en" scanned={false} />);
  const unavailable = renderToStaticMarkup(<PackageInventoryButton lang="en" scanned />);
  const empty = renderToStaticMarkup(<PackageInventoryList lang="en" inventory={{ items: [], partial: false }} />);
  expect(pending).toContain('Scan to view');
  expect(unavailable).toContain('unavailable');
  expect(empty).toContain('No updates or runtimes');
  expect(empty).not.toContain('incomplete');
});
