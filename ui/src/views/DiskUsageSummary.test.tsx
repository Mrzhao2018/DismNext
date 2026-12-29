import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { DiskAnalysisReport, DiskTreeNode } from '../api';
import { DiskUsageSummary, MeasurementDetails } from './DiskUsageSummary';
import { TreemapReadout } from './DiskTreemap';

const tree: DiskTreeNode = {
  name: 'root', path: 'C:\\root', is_dir: true, is_aggregate: false, is_cache_hint: false,
  size_bytes: 128, file_count: 2, dir_count: 1, aggregate_count: 0, ext: null, children: [],
};
const measuredTree = {
  ...tree, size_bytes: 0, usage: {
    logical_bytes: 128, shared_files: 0, shared_bytes: 0, compressed_files: 1, sparse_files: 1,
    unreadable_entries: 1, unmeasured_files: 1, reparse_entries: 3, offline_entries: 2,
  },
};
const report: DiskAnalysisReport = {
  root_path: tree.path, elapsed_ms: 2, scan_started_at: 'now', total_bytes: 128, total_dirs: 1, total_files: 2,
  tree, largest_files: [], extensions: [],
  allocation: { status: 'measured', allocated_bytes: 0, hard_link_aliases: 0, unmeasured_files: 1, unreadable_entries: 1 },
  allocated_view: {
    tree: measuredTree, extensions: [], largest_files: [], linked_files: 0, linked_bytes: 0,
    skipped_samples: [{ path: 'C:\\root\\<sample>', kind: 'offline' }],
  },
};
const props = { report, allocated: true, busy: false, stale: false, onChange: vi.fn(), onMeasure: vi.fn() };

it('offers a local mode switch and avoids reporting zero when allocation is unknown', () => {
  const html = renderToStaticMarkup(<DiskUsageSummary {...props} lang="zh" />);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html.match(/aria-pressed="false"/g)).toHaveLength(1);
  expect(html).toContain('128 B');
  expect(html).toContain('部分');
  expect(html).not.toContain('0 B');
  expect(html).toContain('跳过 5 项');
  expect(html).toContain('测量详情');
});

it('shows a rescan action instead of stale allocation after recycling', () => {
  const stale = { ...report, allocation: undefined, allocated_view: undefined };
  const html = renderToStaticMarkup(<DiskUsageSummary {...props} report={stale} allocated={false} stale lang="en" />);
  expect(html).not.toContain('aria-pressed');
  expect(html).toContain('Rescan with allocation');
  expect(html).toContain('Files changed');
});

it('limits the deduplication claim to the allocated view when showing logical file lengths', () => {
  const html = renderToStaticMarkup(<DiskUsageSummary {...props} allocated={false} lang="zh" />);
  expect(html).toContain('按路径计数');
  expect(html).toContain('实际占用已合并');
});

it('distinguishes skipped, unreadable and unmeasured entries and escapes sample paths', () => {
  const html = renderToStaticMarkup(<MeasurementDetails report={report} lang="zh" />);
  for (const label of ['稀疏文件', '压缩文件', '脱机或占位项', '重解析点', '无法读取', '未测得占用', '&lt;sample&gt;']) {
    expect(html).toContain(label);
  }
});

it('uses the selected node for the persistent readout, including shared and partial rows', () => {
  const readout = (node: DiskTreeNode) => renderToStaticMarkup(
    <TreemapReadout lang="en" selectedNode={node} rootPath={tree.path} sizeLabel="Allocated" extDescMap={new Map()} />,
  );
  const partial = readout(measuredTree);
  expect(partial).toContain('Partial');
  expect(partial).toContain('Logical size 128 B');
  expect(partial).not.toContain('0 B');
  const shared = readout({ ...tree, is_aggregate: true, is_dir: false, ext: '(shared)' });
  expect(shared).toContain('Shared hard links');
  expect(shared).not.toContain(tree.path);
});
