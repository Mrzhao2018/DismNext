import { diskNodeKey, diskNodeName, isSharedRow, partialUsage, squarifyRects } from '../diskAnalysis';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent, type MouseEvent } from 'react';
import { Badge, Text, tokens } from '@fluentui/react-components';
import { formatBytes, type DiskTreeNode, type Lang } from '../api';

export interface PaintedLeaf {
  node: DiskTreeNode;
  ancestorPaths: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

const DIR_FALLBACK_COLORS = [
  '#6358d9', '#3989bd', '#20877e', '#9372d5', '#d67c49', '#516daf', '#b75785', '#62768e',
];

export function adjustHexColor(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const apply = (c: number) => (factor >= 0 ? clamp(c + (255 - c) * factor) : clamp(c * (1 + factor)));
  const nr = apply(r).toString(16).padStart(2, '0');
  const ng = apply(g).toString(16).padStart(2, '0');
  const nb = apply(b).toString(16).padStart(2, '0');
  return `#${nr}${ng}${nb}`;
}

function collectTreemapLeaves(
  node: DiskTreeNode,
  x: number,
  y: number,
  w: number,
  h: number,
  ancestors: string[],
  extColorMap: Map<string, string>,
  fallbackIdx: number,
  out: PaintedLeaf[]
): void {
  if (w < 1.2 || h < 1.2 || node.size_bytes <= 0) return;
  if (!node.is_dir || node.children.length === 0 || (w < 6 && h < 6)) {
    const color =
      isSharedRow(node)
        ? '#7851a4'
        : node.is_aggregate
        ? '#595959'
        : node.ext
        ? extColorMap.get(node.ext) || '#0078D4'
        : DIR_FALLBACK_COLORS[fallbackIdx % DIR_FALLBACK_COLORS.length];
    out.push({
      node,
      ancestorPaths: ancestors,
      x,
      y,
      w,
      h,
      color,
    });
    return;
  }

  const nextAncestors = [...ancestors, node.path];
  const pad = w > 18 && h > 18 ? 1 : 0;
  const rects = squarifyRects(node.children, x + pad, y + pad, w - pad * 2, h - pad * 2);
  rects.forEach((r, idx) => {
    collectTreemapLeaves(
      r.node,
      r.x,
      r.y,
      r.w,
      r.h,
      nextAncestors,
      extColorMap,
      fallbackIdx + idx + 1,
      out
    );
  });
}

export function createTreemapHover() {
  let leaf: PaintedLeaf | null = null;
  const subscribers = new Set<() => void>();
  return {
    get: () => leaf,
    subscribe: (callback: () => void) => {
      subscribers.add(callback);
      return () => { subscribers.delete(callback); };
    },
    set: (next: PaintedLeaf | null) => {
      if (leaf === next) return;
      leaf = next;
      subscribers.forEach((callback) => callback());
    },
  };
}

type TreemapHover = ReturnType<typeof createTreemapHover>;

interface TreemapCanvasProps {
  className: string;
  sizeLabel: string;
  root: DiskTreeNode | null;
  lang: Lang;
  activeExt: string | null;
  selectedPath: string | null;
  extColorMap: Map<string, string>;
  visible: boolean;
  hover: TreemapHover;
  onSelect: (leaf: PaintedLeaf) => void;
  onZoom: (leaf: PaintedLeaf) => void;
}

export function TreemapCanvas({
  className, sizeLabel, lang, root: zoomRootNode, activeExt, selectedPath, extColorMap, visible, hover, onSelect, onZoom,
}: TreemapCanvasProps) {
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const [canvasSize, setCanvasSize] = useState({ w: 800, h: 260 });
  const pendingFrame = useRef<number | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const hoveredLeaf = useSyncExternalStore(hover.subscribe, hover.get);

  useEffect(() => {
    const host = canvasWrapRef.current;
    if (!host) return;
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      if (w > 20 && h > 20) {
        setCanvasSize((previous) => previous.w === w && previous.h === h ? previous : { w, h });
      }
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const paintedLeaves = useMemo(() => {
    if (!zoomRootNode) return [];
    const leaves: PaintedLeaf[] = [];
    collectTreemapLeaves(
      zoomRootNode,
      0,
      0,
      canvasSize.w,
      canvasSize.h,
      [],
      extColorMap,
      0,
      leaves
    );
    return leaves;
  }, [zoomRootNode, canvasSize, extColorMap]);

  // Draw 3D Cushion Treemap onto HiDPI canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(canvasSize.w * dpr));
    const height = Math.max(1, Math.floor(canvasSize.h * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasSize.w, canvasSize.h);

    for (const leaf of paintedLeaves) {
      if (leaf.w < 1 || leaf.h < 1) continue;
      const isExtDimmed =
        activeExt !== null && (leaf.node.is_dir ? true : leaf.node.ext !== activeExt);
      const isSelected =
        selectedPath !== null && selectedPath !== zoomRootNode?.path &&
        (diskNodeKey(leaf.node) === selectedPath || leaf.ancestorPaths.includes(selectedPath));

      ctx.save();
      if (isExtDimmed) {
        ctx.globalAlpha = 0.18;
      }

      // Let the themed card show through the gutters. Only larger leaves
      // need a gradient and text, which keeps dense maps inexpensive to draw.
      const inset = Math.min(leaf.w, leaf.h) >= 6 ? 0.6 : 0;
      const x = leaf.x + inset;
      const y = leaf.y + inset;
      const w = leaf.w - 2 * inset;
      const h = leaf.h - 2 * inset;
      if (Math.min(w, h) >= 12) {
        const grad = ctx.createLinearGradient(x, y, x + w, y + h);
        grad.addColorStop(0, adjustHexColor(leaf.color, -0.12));
        grad.addColorStop(1, adjustHexColor(leaf.color, 0.16));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, 3);
        ctx.fill();
      } else {
        ctx.fillStyle = leaf.color;
        ctx.fillRect(x, y, w, h);
      }

      if (isSelected && !isExtDimmed && w > 5 && h > 5) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
      }

      if (w >= 68 && h >= 24 && !isExtDimmed) {
        ctx.beginPath();
        ctx.rect(x + 6, y + 2, w - 12, h - 4);
        ctx.clip();
        const label = diskNodeName(leaf.node, lang);
        ctx.fillStyle = '#ffffff';
        ctx.font = '600 13px "Segoe UI", "Microsoft YaHei UI", sans-serif';
        ctx.shadowColor = 'rgba(0,0,0,0.6)';
        ctx.shadowBlur = 3;
        ctx.fillText(label, x + 7, y + 17);
        if (h >= 46 && w >= 90) {
          ctx.font = '13px "Segoe UI", "Microsoft YaHei UI", sans-serif';
          const partial = partialUsage(leaf.node) ? (lang === 'zh' ? ' · 部分' : ' · Partial') : '';
          ctx.fillText(formatBytes(leaf.node.size_bytes) + partial, x + 7, y + 35);
        }
      }

      ctx.restore();
    }

  }, [paintedLeaves, canvasSize, activeExt, selectedPath, zoomRootNode, lang]);

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const dpr = window.devicePixelRatio || 1;
    overlay.width = Math.max(1, Math.floor(canvasSize.w * dpr));
    overlay.height = Math.max(1, Math.floor(canvasSize.h * dpr));
    overlay.getContext('2d')?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }, [canvasSize]);

  useEffect(() => {
    const ctx = overlayRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasSize.w, canvasSize.h);
    if (!hoveredLeaf || !visible) return;
    ctx.strokeStyle = '#60CDFF';
    ctx.lineWidth = 2;
    ctx.strokeRect(hoveredLeaf.x + 1, hoveredLeaf.y + 1,
      Math.max(1, hoveredLeaf.w - 2), Math.max(1, hoveredLeaf.h - 2));
  }, [canvasSize, hoveredLeaf, visible]);

  const clearHover = () => {
    if (pendingFrame.current !== null) {
      window.cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = null;
    }
    hover.set(null);
  };

  useEffect(() => () => {
    if (pendingFrame.current !== null) {
      window.cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = null;
    }
    hover.set(null);
  }, [hover, paintedLeaves, visible]);

  const hitTest = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    for (let i = paintedLeaves.length - 1; i >= 0; i--) {
      const leaf = paintedLeaves[i];
      if (x >= leaf.x && x <= leaf.x + leaf.w && y >= leaf.y && y <= leaf.y + leaf.h) return leaf;
    }
    return null;
  };

  const movePointer = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === 'touch') return;
    pointer.current = { x: event.clientX, y: event.clientY };
    if (pendingFrame.current !== null) return;
    pendingFrame.current = window.requestAnimationFrame(() => {
      pendingFrame.current = null;
      hover.set(hitTest(pointer.current.x, pointer.current.y));
    });
  };

  const select = (event: MouseEvent<HTMLCanvasElement>, action: (leaf: PaintedLeaf) => void) => {
    const leaf = hitTest(event.clientX, event.clientY);
    if (leaf) action(leaf);
  };

  return (
    <div ref={canvasWrapRef} className={className}>
      <canvas
        ref={canvasRef}
        aria-label={sizeLabel + (lang === 'zh' ? '树图' : ' treemap')}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'crosshair' }}
        onPointerMove={movePointer}
        onPointerLeave={clearHover}
        onClick={(event) => select(event, onSelect)}
        onDoubleClick={(event) => select(event, onZoom)}
      />
      {!paintedLeaves.length && <div style={{
        position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
        color: tokens.colorNeutralForeground3, pointerEvents: 'none',
      }}>{zoomRootNode && partialUsage(zoomRootNode)
        ? (lang === 'zh' ? '测量不完整，暂无已知占用可绘制' : 'Incomplete measurement. No known allocation to plot.')
        : (lang === 'zh' ? '没有可显示的空间占用' : 'No disk usage to display')}</div>}
      <canvas
        ref={overlayRef}
        aria-hidden="true"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      />
      {hoveredLeaf && <div style={{
        position: 'absolute', insetInline: 6, [hoveredLeaf.y < canvasSize.h / 2 ? 'bottom' : 'top']: 6,
        pointerEvents: 'none', padding: '5px 8px', borderRadius: tokens.borderRadiusMedium,
        background: 'rgba(20, 24, 36, 0.92)', color: '#fff', display: 'flex', gap: 8, alignItems: 'center',
      }}>
        <Text truncate wrap={false} size={200} style={{ minWidth: 0, flex: 1 }}>
          {hoveredLeaf.node.is_aggregate ? diskNodeName(hoveredLeaf.node, lang) : hoveredLeaf.node.path}
        </Text>
        <Text weight="semibold" size={200}>
          {sizeLabel} · {formatBytes(hoveredLeaf.node.size_bytes)}
          {partialUsage(hoveredLeaf.node) && (lang === 'zh' ? ' · 部分' : ' · Partial')}
        </Text>
      </div>}
    </div>
  );
}

export function TreemapReadout({ selectedNode: node, sizeLabel, rootPath, extDescMap, lang }: {
  selectedNode: DiskTreeNode | null;
  sizeLabel: string;
  rootPath: string;
  extDescMap: Map<string, string>;
  lang: Lang;
}) {
  const zh = lang === 'zh';
  if (!node) return <Text size={200}>{zh ? '就绪' : 'Ready'}</Text>;
  const usage = node.usage;
  const partial = partialUsage(node);
  const label = node.is_aggregate ? diskNodeName(node, lang) : node.path;
  const notes = [];
  if (isSharedRow(node)) {
    notes.push(zh ? '只读汇总，同一文件的多个硬链接仅计一次。' : 'Read-only total. Multiple links to one file count once.');
  }
  if (usage) {
    notes.push((zh ? '逻辑大小 ' : 'Logical size ') + formatBytes(usage.logical_bytes));
    if (usage.shared_bytes > 0) {
      const reason = node.path === rootPath
        ? (zh ? '未找齐链接，已计入根目录 ' : 'Incomplete link sets included at root ')
        : (zh ? '共享部分已计入上级目录 ' : 'Shared data counted in ancestors ');
      notes.push(reason + formatBytes(usage.shared_bytes));
    }
    if (usage.sparse_files) notes.push((zh ? '稀疏文件 ' : 'Sparse files ') + usage.sparse_files.toLocaleString());
    if (usage.compressed_files) notes.push((zh ? '压缩文件 ' : 'Compressed files ') + usage.compressed_files.toLocaleString());
    if (usage.offline_entries) notes.push((zh ? '脱机项 ' : 'Offline ') + usage.offline_entries.toLocaleString());
    if (usage.reparse_entries) notes.push((zh ? '重解析点 ' : 'Reparse points ') + usage.reparse_entries.toLocaleString());
    if (usage.unreadable_entries) notes.push((zh ? '无法读取 ' : 'Unreadable ') + usage.unreadable_entries.toLocaleString());
    if (usage.unmeasured_files) notes.push((zh ? '未测得 ' : 'Unmeasured ') + usage.unmeasured_files.toLocaleString());
  }
  return (
    <div style={{ minWidth: 0, flex: '1 1 320px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Text size={200} truncate wrap={false} title={label} style={{
          minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', fontFamily: tokens.fontFamilyMonospace,
        }}>
          {label}
        </Text>
        <Badge appearance="tint" color={partial ? 'warning' : 'brand'} style={{ flexShrink: 0 }}>
          {sizeLabel} · {partial && node.size_bytes === 0 ? '—' : formatBytes(node.size_bytes)}
          {partial && (zh ? ' · 部分' : ' · Partial')}
        </Badge>
        {node.ext && extDescMap.get(node.ext) && (
          <Text size={200} truncate wrap={false} title={extDescMap.get(node.ext)}
            style={{ color: tokens.colorNeutralForeground3, minWidth: 0, maxWidth: '30%', flexShrink: 0 }}>
            {extDescMap.get(node.ext)}
          </Text>
        )}
      </div>
      {!!notes.length && <Text size={200} block style={{ color: tokens.colorNeutralForeground2, marginTop: 4 }}>
        {notes.join(' · ')}
      </Text>}
    </div>
  );
}
