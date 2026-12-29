import { describe, expect, it } from 'vitest';
import type { DiskAnalysisReport, DiskNodeUsage, DiskTreeNode } from './api';
import {
  diskNodeKey, diskNodeName, diskView, findDiskNode, nestedAllocatedChildren, partialUsage, rankedFileSize,
  removeNodeFromTree, sameOrBelow, squarifyRects,
} from './diskAnalysis';

function node(path: string, size: number, fields: Partial<DiskTreeNode> = {}): DiskTreeNode {
  return {
    name: path.slice(path.lastIndexOf('/') + 1),
    path,
    is_dir: false,
    is_aggregate: false,
    is_cache_hint: false,
    aggregate_count: 0,
    size_bytes: size,
    file_count: 1,
    dir_count: 0,
    ext: null,
    children: [],
    ...fields,
  };
}

describe('allocation rankings', () => {
  const usage: DiskNodeUsage = {
    logical_bytes: 8, shared_bytes: 0, shared_files: 0, sparse_files: 0, compressed_files: 0,
    offline_entries: 0, reparse_entries: 0, unreadable_entries: 0, unmeasured_files: 0,
  };
  const sparse = { name: 'virtual', path: 'root/virtual', ext: 'vhd', size_bytes: 900, allocated_bytes: 0, sparse: true };
  const linked = { name: 'linked', path: 'root/linked', ext: 'log', size_bytes: 8, allocated_bytes: 32, link_count: 2 };
  const ext = { ext: 'vhd', description: { en: 'Virtual disk', zh: '虚拟磁盘' }, size_bytes: 900, file_count: 1, color: '#abc' };
  const shared = node('root', 32, { is_aggregate: true, ext: '(shared)', file_count: 2, aggregate_count: 2 });
  const logical = node('root', 908, { is_dir: true, children: [node(sparse.path, 900), node(linked.path, 8)] });
  const allocated = node('root', 32, { is_dir: true, usage, children: [shared, node(sparse.path, 0, { usage })] });
  const report: DiskAnalysisReport = {
    root_path: 'root', scan_started_at: 'now', elapsed_ms: 5, total_bytes: 908, total_files: 2, total_dirs: 1,
    tree: logical, largest_files: [sparse], extensions: [ext],
    allocation: { status: 'measured', allocated_bytes: 32, hard_link_aliases: 1, unreadable_entries: 0, unmeasured_files: 0 },
    allocated_view: {
      tree: allocated, largest_files: [linked], extensions: [{ ...ext, ext: 'log', size_bytes: 32 }],
      linked_bytes: 32, linked_files: 1, skipped_samples: [],
    },
  };

  it('switches all three rankings together and preserves the logical report for history and recycling', () => {
    const view = diskView(report, true);
    expect(view.tree).toBe(allocated);
    expect(view.extensions[0].size_bytes).toBe(32);
    expect(view.largest_files[0]).toBe(linked);
    expect(rankedFileSize(linked, true)).toBe(32);
    expect(rankedFileSize(linked, false)).toBe(8);
    expect(rankedFileSize(sparse, true)).toBe(0);
    expect(diskView(report, false).tree).toBe(logical);
    expect(report.largest_files).toEqual([sparse]);
    expect(removeNodeFromTree(report.tree, sparse.path).removedBytes).toBe(900);
  });

  it('falls back to the logical ranking without a valid allocation view', () => {
    expect(diskView({ ...report, allocation: undefined }, true).tree).toBe(logical);
    expect(diskView({ ...report, allocated_view: undefined }, true).allocated).toBe(false);
    expect(diskView({ ...report, allocation: { status: 'unsupported_file_system' } }, true).largest_files).toEqual([sparse]);
  });

  it('separates both virtual rows from their real parent with the same path', () => {
    const omitted = node('root', 4, { is_aggregate: true, aggregate_count: 6 });
    const root = { ...allocated, children: [shared, omitted] };
    for (const row of [root, shared, omitted]) expect(findDiskNode(root, diskNodeKey(row))).toBe(row);
    expect(diskNodeName(shared, 'zh')).toBe('共享硬链接');
    expect(diskNodeName(omitted, 'en')).toContain('smaller items');
  });

  it('subtracts external links once when expanding a directory and reorders the shared row', () => {
    const local = node('root/file', 20);
    const root = { ...allocated, usage: { ...usage, shared_bytes: 24, shared_files: 1 }, children: [shared, local] };
    expect(nestedAllocatedChildren(root)).toEqual([local, { ...shared, size_bytes: 8, file_count: 1, aggregate_count: 1 }]);
    expect(root.children[0].size_bytes).toBe(32);
    expect(nestedAllocatedChildren({ ...root, usage: { ...usage, shared_bytes: 32, shared_files: 2 } })).toEqual([local]);
    expect(nestedAllocatedChildren({ ...root, children: [local] })).toBeNull();
  });

  it('distinguishes unknown measurements from sparse zero-byte allocation and intentional skips', () => {
    expect(partialUsage(allocated)).toBe(false);
    expect(partialUsage(node('sparse', 0, { usage: { ...usage, sparse_files: 1 } }))).toBe(false);
    expect(partialUsage(node('skips', 0, { usage: { ...usage, reparse_entries: 2, offline_entries: 3 } }))).toBe(false);
    expect(partialUsage(node('partial', 0, { usage: { ...usage, unmeasured_files: 1 } }))).toBe(true);
    expect(partialUsage(node('partial', 20, { usage: { ...usage, unreadable_entries: 1 } }))).toBe(true);
  });
});

describe('treemap geometry', () => {
  it('assigns proportional areas inside the original bounds', () => {
    const nodes = [node('large', 50), node('medium', 25), node('small', 25), node('empty', 0)];
    const rects = squarifyRects(nodes, 4, 7, 80, 50);
    expect(rects.map(({ node }) => node.path)).toEqual(['large', 'medium', 'small']);
    for (const rect of rects) {
      expect(rect.x).toBeGreaterThanOrEqual(4);
      expect(rect.y).toBeGreaterThanOrEqual(7);
      expect(rect.x + rect.w).toBeLessThanOrEqual(84.000001);
      expect(rect.y + rect.h).toBeLessThanOrEqual(57.000001);
      expect(rect.w * rect.h).toBeCloseTo(rect.node.size_bytes * 40);
    }
    expect(squarifyRects(nodes, 0, 0, 0, 30)).toEqual([]);
  });
});

describe('removing recycled nodes', () => {
  it('normalizes Windows paths while requiring a directory boundary', () => {
    expect(sameOrBelow('c:/Cache/tmp.log', 'C:\\CACHE\\')).toBe(true);
    expect(sameOrBelow('c:/Cache', 'C:\\Cache\\')).toBe(true);
    expect(sameOrBelow('C:/CacheBackup/file', 'C:/Cache')).toBe(false);
  });

  it('updates ancestor totals and preserves aggregate entries', () => {
    const file = node('C:/root/cache/file', 20);
    const aggregate = node('C:/root/cache/file', 15, { is_aggregate: true, file_count: 2 });
    const dir = node('C:/root/cache', 35, {
      is_dir: true,
      children: [file, aggregate],
      file_count: 3,
    });
    const root = node('C:/root', 35, {
      is_dir: true,
      children: [dir],
      file_count: 3,
      dir_count: 1,
    });

    const updated = removeNodeFromTree(root, 'c:\\ROOT\\cache\\file');
    expect(updated).toMatchObject({ removedBytes: 20, removedFiles: 1, removedDirs: 0 });
    expect(updated.updated).toMatchObject({ size_bytes: 15, file_count: 2, dir_count: 1 });
    expect(updated.updated.children[0].children).toEqual([aggregate]);
    expect(root.children[0].children).toEqual([file, aggregate]);

    const withoutDir = removeNodeFromTree(updated.updated, dir.path);
    expect(withoutDir).toMatchObject({ removedBytes: 15, removedFiles: 2, removedDirs: 1 });
    expect(withoutDir.updated).toMatchObject({ size_bytes: 0, file_count: 0, dir_count: 0 });
  });
});
