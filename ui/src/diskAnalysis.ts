import type { DiskAnalysisReport, DiskTreeNode, Lang, LargeFileEntry } from './api';

export function diskView(report: DiskAnalysisReport, allocated: boolean) {
  // Each ranking is truncated on the server. Sorting the logical top N here
  // would lose entries that occur only in the allocation ranking.
  const measured = allocated && report.allocation?.status === 'measured' && report.allocated_view;
  const { tree, extensions, largest_files } = measured || report;
  return { tree, extensions, largest_files, allocated: Boolean(measured) };
}

export function isSharedRow(node: DiskTreeNode) {
  return node.is_aggregate && node.ext === '(shared)';
}

// Aggregate rows use their parent directory's path on the wire. Keep their
// selection keys separate so clicking a summary can never target its parent.
export function diskNodeKey(node: DiskTreeNode) {
  return node.is_aggregate ? (isSharedRow(node) ? '|shared|' : '|other|') + node.path : node.path;
}

export function findDiskNode(node: DiskTreeNode, key: string): DiskTreeNode | null {
  if (diskNodeKey(node) === key) return node;
  for (const child of node.children) {
    const found = findDiskNode(child, key);
    if (found) return found;
  }
  return null;
}

export function diskNodeName(node: DiskTreeNode, lang: Lang) {
  if (!node.is_aggregate) return node.name;
  if (isSharedRow(node)) return lang === 'zh' ? '共享硬链接' : 'Shared hard links';
  return lang === 'zh' ? `其余 ${node.aggregate_count} 个较小项` : `+${node.aggregate_count} smaller items`;
}

export function partialUsage(node: DiskTreeNode) {
  const info = node.usage;
  return !!info && (info.unmeasured_files > 0 || info.unreadable_entries > 0);
}

export function rankedFileSize(file: LargeFileEntry, allocated: boolean) {
  return allocated ? file.allocated_bytes : file.size_bytes;
}

// A nested scan initially owns every shared file with links outside its
// boundary. The main scan has already attributed these in an ancestor.
export function nestedAllocatedChildren(root: DiskTreeNode): DiskTreeNode[] | null {
  const usage = root.usage;
  if (!usage) return null;
  if (!usage.shared_bytes && !usage.shared_files) return root.children;
  const shared = root.children.find(isSharedRow);
  if (!shared || shared.size_bytes < usage.shared_bytes || shared.file_count < usage.shared_files) return null;
  const size = shared.size_bytes - usage.shared_bytes;
  const children = root.children.filter((node) => node !== shared);
  if (size) {
    const count = shared.file_count - usage.shared_files;
    const index = children.findIndex((node) => node.is_aggregate || node.size_bytes < size);
    children.splice(index < 0 ? children.length : index, 0,
      { ...shared, size_bytes: size, file_count: count, aggregate_count: count });
  }
  return children;
}

export function squarifyRects(
  nodes: DiskTreeNode[],
  x: number,
  y: number,
  w: number,
  h: number
): { node: DiskTreeNode; x: number; y: number; w: number; h: number }[] {
  const valid = nodes.filter((n) => n.size_bytes > 0);
  if (valid.length === 0 || w < 1.5 || h < 1.5) return [];
  const total = valid.reduce((a, b) => a + b.size_bytes, 0);
  if (total <= 0) return [];

  const area = w * h;
  const items = valid.map((node) => ({
    node,
    area: (node.size_bytes / total) * area,
  }));

  const out: { node: DiskTreeNode; x: number; y: number; w: number; h: number }[] = [];
  let cx = x;
  let cy = y;
  let cw = w;
  let ch = h;
  let row: { node: DiskTreeNode; area: number }[] = [];

  const worst = (r: { area: number }[], side: number): number => {
    if (r.length === 0 || side <= 0) return Infinity;
    let sum = 0;
    let maxA = 0;
    let minA = Infinity;
    for (const it of r) {
      sum += it.area;
      if (it.area > maxA) maxA = it.area;
      if (it.area < minA) minA = it.area;
    }
    const s2 = side * side;
    const sum2 = sum * sum;
    return Math.max((s2 * maxA) / sum2, sum2 / (s2 * Math.max(minA, 0.0001)));
  };

  const commit = (r: { node: DiskTreeNode; area: number }[]) => {
    const sum = r.reduce((a, b) => a + b.area, 0);
    if (sum <= 0) return;
    if (cw >= ch) {
      const stripW = sum / ch;
      let oy = cy;
      for (const it of r) {
        const ih = it.area / stripW;
        out.push({ node: it.node, x: cx, y: oy, w: stripW, h: ih });
        oy += ih;
      }
      cx += stripW;
      cw -= stripW;
    } else {
      const stripH = sum / cw;
      let ox = cx;
      for (const it of r) {
        const iw = it.area / stripH;
        out.push({ node: it.node, x: ox, y: cy, w: iw, h: stripH });
        ox += iw;
      }
      cy += stripH;
      ch -= stripH;
    }
  };

  for (const item of items) {
    const side = Math.min(cw, ch);
    if (row.length === 0) {
      row.push(item);
      continue;
    }
    const cand = [...row, item];
    if (worst(cand, side) <= worst(row, side)) {
      row = cand;
    } else {
      commit(row);
      row = [item];
    }
  }
  if (row.length > 0) commit(row);
  return out;
}

export function recyclePathKey(path: string) {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function sameOrBelow(path: string, parent: string) {
  const key = recyclePathKey(path);
  const parentKey = recyclePathKey(parent);
  return key === parentKey || key.startsWith(`${parentKey}\\`);
}

export function removeNodeFromTree(
  node: DiskTreeNode,
  targetPath: string
): { updated: DiskTreeNode; removedBytes: number; removedFiles: number; removedDirs: number } {
  let removedBytes = 0;
  let removedFiles = 0;
  let removedDirs = 0;
  const nextChildren: DiskTreeNode[] = [];

  for (const ch of node.children) {
    if (!ch.is_aggregate && recyclePathKey(ch.path) === recyclePathKey(targetPath)) {
      removedBytes += ch.size_bytes;
      removedFiles += ch.file_count;
      removedDirs += ch.dir_count + (ch.is_dir ? 1 : 0);
      continue;
    }
    if (ch.is_dir && ch.children.length > 0) {
      const sub = removeNodeFromTree(ch, targetPath);
      if (sub.removedBytes > 0 || sub.removedFiles > 0 || sub.removedDirs > 0) {
        removedBytes += sub.removedBytes;
        removedFiles += sub.removedFiles;
        removedDirs += sub.removedDirs;
      }
      nextChildren.push(sub.updated);
    } else {
      nextChildren.push(ch);
    }
  }

  return {
    updated: {
      ...node,
      size_bytes: Math.max(0, node.size_bytes - removedBytes),
      file_count: Math.max(0, node.file_count - removedFiles),
      dir_count: Math.max(0, node.dir_count - removedDirs),
      children: nextChildren,
    },
    removedBytes,
    removedFiles,
    removedDirs,
  };
}
