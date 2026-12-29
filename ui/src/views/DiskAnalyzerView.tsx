import { DuplicateResults } from './DuplicateResults';
import { DiskScanControls, scanPath } from './DiskScanControls';
import { DiskHistoryDialog } from './DiskHistoryDialog';
import { DiskAdvice, preventsDirectRecycle, useDiskAdvice } from './DiskAdvice';
import { DiskUsageSummary } from './DiskUsageSummary';
import {
  diskNodeKey, diskNodeName, diskView, findDiskNode, isSharedRow, nestedAllocatedChildren, partialUsage, rankedFileSize,
  recyclePathKey, removeNodeFromTree, sameOrBelow,
} from '../diskAnalysis';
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
  MessageBar,
  MessageBarBody,
  Spinner,
  Tab,
  TabList,
  Text,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowUp20Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Copy16Regular,
  Delete16Regular,
  Dismiss16Regular,
  Document16Regular,
  DocumentCopy20Regular,
  Folder16Regular,
  FolderOpen16Regular,
  Info16Regular,
  ZoomIn16Regular,
  ZoomOut16Regular,
} from '@fluentui/react-icons';
import {
  DiskAnalysisReport,
  DiskPreset,
  DiskTreeNode,
  DuplicateRecycleResult,
  DuplicateRecycleTarget,
  DuplicateScanReport,
  Lang,
  OrphanDirEntry,
  PathRecyclePreview,
  PathRecycleResult,
  SystemInfo,
  api,
  formatBytes,
  pickText,
} from '../api';
import { useScanJob } from '../useScanJob';
import { ScanStatusBar } from '../ScanStatusBar';
import { VirtualRows } from './VirtualRows';
import { adjustHexColor, createTreemapHover, TreemapCanvas, TreemapReadout, type PaintedLeaf } from './DiskTreemap';

interface Props {
  visible: boolean;
  lang: Lang;
  onOpenRule: (id: string) => void;
  onOpenManager?: (section: 'windows_apps' | 'components') => void;
  onSystemUpdated?: (sys: SystemInfo) => void;
}

interface FlatTreeRow {
  node: DiskTreeNode;
  depth: number;
  parentBytes: number;
  hasChildren: boolean;
  isExpanded: boolean;
  isLoading: boolean;
}

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0,
    gap: '12px', overflowY: 'auto', boxSizing: 'border-box', padding: '2px 4px 4px 2px',
    fontVariantNumeric: 'tabular-nums',
    '@media (max-height: 760px)': { gap: '8px' },
  },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', minWidth: 0 },
  tabs: {
    display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flexShrink: 0,
    justifyContent: 'space-between', padding: '0 6px',
  },
  workspaceSplit: {
    flex: '1 0 350px', minHeight: 0, display: 'flex', flexDirection: 'column',
    '@media (min-width: 1141px) and (max-height: 760px)': { flexBasis: '300px' },
    '@media (max-width: 1140px)': { flexBasis: '740px', gap: '12px' },
  },
  topSplit: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1.35fr) minmax(0, 1fr)', gap: '12px',
    minHeight: '180px',
    '@media (max-height: 760px)': { minHeight: '146px' },
    '@media (max-width: 1140px)': {
      gridTemplateColumns: 'minmax(0, 1fr)', gridTemplateRows: '1.25fr 1fr', minHeight: '500px',
    },
  },
  fullWorkspace: { flexBasis: '290px', '@media (max-width: 1140px)': { flexBasis: '320px' } },
  fullPane: {
    display: 'flex', flex: 1, minHeight: 0, flexDirection: 'column',
  },
  paneCard: {
    display: 'flex', flexDirection: 'column', borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1, boxShadow: tokens.shadow2,
    overflow: 'hidden', minHeight: 0, minWidth: 0,
  },
  tableHeader: {
    display: 'grid', alignItems: 'center', padding: '9px 12px', fontSize: tokens.fontSizeBase200,
    fontWeight: 600, color: tokens.colorNeutralForeground2,
    backgroundColor: tokens.colorNeutralBackground2, flexShrink: 0, userSelect: 'none',
  },
  treeGridCols: {
    gridTemplateColumns: 'minmax(0, 1fr) minmax(54px, 14%) 52px 84px 60px', gap: '8px',
    '@media (max-width: 720px)': {
      gridTemplateColumns: 'minmax(0, 1fr) 54px 84px',
      '& > :nth-child(2), & > :nth-child(5)': { display: 'none' },
    },
  },
  extGridCols: {
    gridTemplateColumns: 'minmax(66px, .8fr) 14px minmax(0, 1fr) 80px 50px 56px', gap: '7px',
    '@media (max-width: 680px)': {
      gridTemplateColumns: 'minmax(0, 1fr) 14px 82px 54px 50px',
      '& > :nth-child(3)': { display: 'none' },
    },
    '@media (max-width: 450px)': {
      gridTemplateColumns: 'minmax(0, 1fr) 14px 76px 52px',
      '& > :nth-child(6)': { display: 'none' },
    },
  },
  largeFileCols: {
    gridTemplateColumns: 'minmax(0, 1fr) 52px 124px 66px', gap: '8px',
    '@media (max-width: 690px)': {
      gridTemplateColumns: 'minmax(0, 1fr) 112px 60px', '& > :nth-child(2)': { display: 'none' },
    },
  },
  scrollBody: { flex: 1, overflowY: 'auto', minHeight: 0 },
  gridRow: {
    display: 'grid', alignItems: 'center', padding: '6px 12px', fontSize: tokens.fontSizeBase200,
    cursor: 'pointer', minHeight: '34px', boxSizing: 'border-box',
    ':hover': { backgroundColor: tokens.colorNeutralBackground1Hover },
    ':focus-visible': { outline: '2px solid ' + tokens.colorBrandStroke1, outlineOffset: '-2px' },
  },
  gridRowSelected: { backgroundColor: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1 },
  textCrop: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  sectionHeader: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap',
    gap: '8px 16px', marginBottom: '12px',
  },
  sectionBody: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '16px 20px', flex: 1, minHeight: 0 },
  resizer: {
    height: '14px', cursor: 'row-resize', display: 'flex', alignItems: 'center', justifyContent: 'center',
    flexShrink: 0, ':hover > div': { backgroundColor: tokens.colorBrandStroke1 },
    '@media (max-width: 1140px)': { display: 'none' },
  },
  resizerPill: { width: '46px', height: '4px', borderRadius: '2px', backgroundColor: tokens.colorNeutralStroke1 },
  treemapCard: { flex: 1, minHeight: '148px', '@media (max-height: 760px)': { minHeight: '124px' } },
  treemapToolbar: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '6px 12px', flexShrink: 0, gap: '6px', flexWrap: 'wrap',
  },
  canvasWrap: {
    position: 'relative', flex: 1, minHeight: '90px', backgroundColor: tokens.colorNeutralBackground2,
    '@media (max-height: 760px)': { minHeight: '68px' },
    overflow: 'hidden', margin: '0 8px 8px', borderRadius: tokens.borderRadiusMedium,
  },
  statusBar: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
    boxSizing: 'border-box', minHeight: '46px', gap: '8px', padding: '8px 12px',
    borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow2, flexShrink: 0,
    '@media (min-height: 600px) and (min-width: 800px)': { position: 'sticky', bottom: 0, zIndex: 1 },
  },
  resultActions: {
    display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap',
    '@media (max-width: 800px)': { flexBasis: '100%' },
  },
});

const TREE_ROW_HEIGHT = 36;

function spliceTreeChildren(
  root: DiskTreeNode,
  targetPath: string,
  children: DiskTreeNode[]
): DiskTreeNode {
  if (root.path === targetPath && root.is_dir) {
    return { ...root, children };
  }
  if (!root.children.length) return root;
  return {
    ...root,
    children: root.children.map((c) => spliceTreeChildren(c, targetPath, children)),
  };
}

function findNodeAndAncestors(
  node: DiskTreeNode,
  targetPath: string,
  trail: string[] = []
): string[] | null {
  if (diskNodeKey(node) === targetPath) return trail;
  for (const ch of node.children) {
    const found = findNodeAndAncestors(ch, targetPath, [...trail, node.path]);
    if (found) return found;
  }
  return null;
}

const skipReasons = {
  keeper_unavailable: { zh: '保留文件已变化或不可用', en: 'The file to keep changed or is unavailable' },
  changed: { zh: '目标自扫描后已变化，请重新扫描。', en: 'The target changed since the scan. Scan again.' },
  missing: { zh: '目标已不在原路径。', en: 'The target is no longer at the original path.' },
  same_file: { zh: '与保留文件或已处理文件指向同一文件', en: 'Refers to the file being kept or already processed' },
  protected: { zh: '目标受保护或路径包含重定向。', en: 'The target is protected or the path contains a redirect.' },
  different_content: { zh: '与保留文件内容不同', en: 'Content differs from the file being kept' },
  unverifiable: { zh: '无法完整核对目标。', en: 'The target could not be completely verified.' },
};

export const DiskAnalyzerView: React.FC<Props> = ({ visible, lang, onSystemUpdated, onOpenRule, onOpenManager }) => {
  const styles = useStyles();
  const [presets, setPresets] = useState<DiskPreset[]>([]);
  const [targetPath, setTargetPath] = useState('');
  const [history, setHistory] = useState<{ initialId?: string } | null>(null);
  const scan = useScanJob();
  const [report, setReport] = useState<DiskAnalysisReport | null>(null);
  const [measureAllocation, setMeasureAllocation] = useState(false);
  const [showAllocated, setShowAllocated] = useState(false);
  const view = useMemo(() => report && diskView(report, showAllocated), [report, showAllocated]);
  const [allocationStale, setAllocationStale] = useState(false);
  const [emptyMeasuredDirs, setEmptyMeasuredDirs] = useState<Set<string>>(new Set());
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [zoomStack, setZoomStack] = useState<string[]>([]);
  const [leftTab, setLeftTab] = useState<'tree' | 'files' | 'duplicates' | 'orphans'>('tree');
  const [dupReport, setDupReport] = useState<DuplicateScanReport | null>(null);
  const [orphanDirs, setOrphanDirs] = useState<OrphanDirEntry[] | null>(null);
  const [orphanLoading, setOrphanLoading] = useState(false);
  const [activeExt, setActiveExt] = useState<string | null>(null);
  const treemapHover = useMemo(createTreemapHover, []);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recycleNotice, setRecycleNotice] = useState<string | null>(null);
  const [recycleResults, setRecycleResults] = useState<(DuplicateRecycleResult | PathRecycleResult)[]>([]);
  const [recycleConfirmTarget, setRecycleConfirmTarget] = useState<{
    paths: string[];
    size_bytes: number;
    label: string;
    review?: PathRecyclePreview;
    reviewError?: string;
    duplicateGroup?: {
      hash: string;
      keeper: DuplicateRecycleTarget;
      candidates: DuplicateRecycleTarget[];
    };
  } | null>(null);
  const [recycling, setRecycling] = useState(false);
  const [topHeightPct, setTopHeightPct] = useState(54);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const splitRef = useRef<HTMLDivElement | null>(null);
  const [revealTreePath, setRevealTreePath] = useState<string | null>(null);

  useEffect(() => {
    api
      .getDiskPresets()
      .then((res) => {
        setPresets(res.presets);
        if (res.presets.length > 0) {
          setTargetPath((current) => current || res.presets[0].path);
        }
      })
      .catch((e) => setErrorMsg(String(e)));
  }, []);

  const runAnalyze = async (pathToScan: string, saveHistory = false, measure = measureAllocation) => {
    const trimmed = scanPath(pathToScan);
    if (!trimmed || scan.active || recycling) return;
    setErrorMsg(null);
    setTargetPath(trimmed);
    try {
      const res = await scan.run({
        kind: 'disk_analysis',
        path: trimmed,
        max_depth: 4,
        measure_allocation: measure,
        save_history: saveHistory,
      });
      if (!res) return;
      setActiveExt(null);
      setLeftTab('tree');
      setRevealTreePath(null);
      setRecycleResults([]);
      setRecycleNotice(null);
      treemapHover.set(null);
      setReport(res);
      setShowAllocated(measure);
      setEmptyMeasuredDirs(new Set());
      if (res.history_item) setHistory({ initialId: res.history_item.id });
      setAllocationStale(false);
      setTargetPath(res.root_path);
      setExpandedPaths(new Set([res.tree.path]));
      setSelectedPath(res.tree.path);
      setZoomStack([res.tree.path]);
      setDupReport(null);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const runDupScan = async (rootPath: string) => {
    const path = scanPath(rootPath);
    if (!path || scan.active || recycling) return;
    setErrorMsg(null);
    if (!report) setTargetPath(path);
    try {
      const res = await scan.run({ kind: 'duplicate_files', path, min_size_bytes: 512 * 1024 });
      if (res) {
        setDupReport(res);
        setRecycleNotice(null);
        setRecycleResults([]);
      }
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const runOrphanScan = async () => {
    setOrphanLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.getOrphanDirs();
      setOrphanDirs(res.orphans);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setOrphanLoading(false);
    }
  };

  const handleSelectLeftTab = (next: 'tree' | 'files' | 'duplicates' | 'orphans') => {
    setLeftTab(next);
    if (next === 'duplicates' && report && (!dupReport || dupReport.root_path !== report.root_path) && !scan.active) {
      void runDupScan(report.root_path);
    }
    if (next === 'orphans' && orphanDirs === null && !orphanLoading) {
      void runOrphanScan();
    }
  };

  const toggleExpand = async (node: DiskTreeNode) => {
    if (!report || !view || !node.is_dir || node.is_aggregate) return;
    const p = node.path;
    if (view.allocated && emptyMeasuredDirs.has(p)) return;
    if (expandedPaths.has(p)) {
      setExpandedPaths((prev) => {
        const next = new Set(prev);
        next.delete(p);
        return next;
      });
      return;
    }

    if (node.children.length === 0 && node.file_count + node.dir_count > 0) {
      if (scan.active || recycling) return;
      setErrorMsg(null);
      setLoadingDirs((prev) => new Set(prev).add(p));
      try {
        // Populate both trees so changing the display never starts a scan.
        const sub = await scan.run({
          kind: 'disk_analysis', path: p, max_depth: 2, measure_allocation: !!report.allocated_view,
        });
        if (!sub) return;
        const logical = findDiskNode(report.tree, p);
        let measured = report.allocated_view;
        const existing = measured && findDiskNode(measured.tree, p);
        const nested = sub.allocated_view?.tree;
        const children = nested && nestedAllocatedChildren(nested);
        if ((logical && logical.size_bytes !== sub.total_bytes)
          || (existing && (!children || !nested?.usage || nested.size_bytes - nested.usage.shared_bytes !== existing.size_bytes))) {
          setErrorMsg(lang === 'zh' ? '目录已变化或无法核对分配量，请重新分析。'
            : 'This folder changed or its allocation could not be verified. Analyze again.');
          return;
        }
        if (measured && existing && children) {
          measured = { ...measured, tree: spliceTreeChildren(measured.tree, p, children) };
          if (!children.length) setEmptyMeasuredDirs((prev) => new Set(prev).add(p));
        }
        setReport({ ...report, allocated_view: measured, tree: spliceTreeChildren(report.tree, p, sub.tree.children) });
      } catch (e) {
        setErrorMsg(String(e));
        return;
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev);
          next.delete(p);
          return next;
        });
      }
    }

    setExpandedPaths((prev) => new Set(prev).add(p));
  };

  const flatRows = useMemo(() => {
    if (!view) return [];
    const rows: FlatTreeRow[] = [];
    const walk = (node: DiskTreeNode, depth: number, parentBytes: number) => {
      const hasChildren = node.is_dir && !node.is_aggregate && !(view.allocated && emptyMeasuredDirs.has(node.path))
        && (node.children.length > 0 || node.file_count + node.dir_count > 0);
      const isExpanded = expandedPaths.has(node.path);
      rows.push({
        node,
        depth,
        parentBytes,
        hasChildren,
        isExpanded,
        isLoading: loadingDirs.has(node.path),
      });
      if (node.is_dir && isExpanded) {
        for (const ch of node.children) {
          walk(ch, depth + 1, node.size_bytes);
        }
      }
    };
    walk(view.tree, 0, view.tree.size_bytes);
    return rows;
  }, [view, expandedPaths, loadingDirs, emptyMeasuredDirs]);

  const extColorMap = useMemo(() => {
    const map = new Map<string, string>();
    view?.extensions.forEach((e) => map.set(e.ext, e.color));
    return map;
  }, [view]);

  const extDescMap = useMemo(() => {
    const map = new Map<string, string>();
    view?.extensions.forEach((e) => map.set(e.ext, pickText(e.description, lang)));
    return map;
  }, [view, lang]);

  const zoomRootNode = useMemo(() => {
    if (!view) return null;
    const zPath = zoomStack[zoomStack.length - 1] || view.tree.path;
    return findDiskNode(view.tree, zPath) || view.tree;
  }, [view, zoomStack]);

  const changeView = (allocated: boolean) => {
    if (!report || allocated === view?.allocated) return;
    const next = diskView(report, allocated);
    treemapHover.set(null);
    setActiveExt(null);
    setShowAllocated(allocated);
    setZoomStack((prev) => prev.filter((path) => findDiskNode(next.tree, path)?.is_dir));
    const target = selectedPath && findDiskNode(next.tree, selectedPath);
    if (target && !target.is_aggregate) setRevealTreePath(target.path);
    else if (!next.largest_files.some((file) => file.path === selectedPath)) {
      setSelectedPath(next.tree.path);
      setRevealTreePath(next.tree.path);
    }
  };

  const selectAndRevealInTree = (path: string) => {
    setSelectedPath(path);
    if (!view) return;
    const ancestors = findNodeAndAncestors(view.tree, path);
    if (ancestors) {
      setExpandedPaths((prev) => {
        const next = new Set(prev);
        ancestors.forEach((p) => next.add(p));
        return next;
      });
      setRevealTreePath(path);
    }
  };

  const handleCanvasClick = (leaf: PaintedLeaf) => {
    setLeftTab('tree');
    selectAndRevealInTree(diskNodeKey(leaf.node));
    if (!leaf.node.is_dir && leaf.node.ext) {
      setActiveExt((prev) => (prev === leaf.node.ext ? prev : null));
    }
  };

  const handleCanvasDoubleClick = (leaf: PaintedLeaf) => {
    if (!view || leaf.node.is_aggregate) return;
    const targetDir = leaf.node.is_dir
      ? leaf.node.path
      : leaf.ancestorPaths[leaf.ancestorPaths.length - 1];
    if (targetDir && targetDir !== zoomStack[zoomStack.length - 1]) {
      const targetNode = findDiskNode(view.tree, targetDir);
      if (targetNode && targetNode.children.length > 0) {
        setZoomStack((prev) => [...prev, targetDir]);
      } else {
        void runAnalyze(targetDir, false, view.allocated || measureAllocation);
      }
    }
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = splitRef.current;
    if (!container) return;
    const onMove = (ev: MouseEvent) => {
      const box = container.getBoundingClientRect();
      const pct = ((ev.clientY - box.top) / box.height) * 100;
      setTopHeightPct(Math.max(25, Math.min(78, pct)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const selectedNode = useMemo<DiskTreeNode | null>(() => {
    if (!view || !selectedPath) return view?.tree || null;
    const found = findDiskNode(view.tree, selectedPath);
    if (found) return found;
    // A file below the loaded tree depth can still be selected in Largest files.
    const file = view.largest_files.find((item) => item.path === selectedPath);
    return file ? {
      ...file, size_bytes: rankedFileSize(file, view.allocated) ?? 0,
      is_dir: false, is_aggregate: false, is_cache_hint: false,
      aggregate_count: 0, file_count: 1, dir_count: 0, children: [],
    } : null;
  }, [view, selectedPath]);

  const revealPath = (path: string) => {
    void api.revealInExplorer(path).then(({ ok }) => {
      if (!ok) setErrorMsg(lang === 'zh' ? '无法定位该路径。' : 'The path is unavailable.');
    }).catch((error) => setErrorMsg(String(error)));
  };

  const prepareRecycle = async (path: string, isDir: boolean, scanStartedAt: string) => {
    if (scan.active || recycling) return;
    const request = { paths: [path], label: path, size_bytes: 0 };
    setRecycleConfirmTarget(request);
    try {
      const review = await scan.run({ kind: 'recycle_review', path, is_dir: isDir, scan_started_at: scanStartedAt });
      if (!review) {
        setRecycleConfirmTarget((current) => current === request ? null : current);
        return;
      }
      setRecycleConfirmTarget((current) => current === request
        ? { ...request, review, size_bytes: review.status === 'ready' ? review.size_bytes : 0 }
        : current);
    } catch (error) {
      setRecycleConfirmTarget((current) => current === request
        ? { ...request, reviewError: String(error) }
        : current);
    }
  };

  const confirmRecycle = async () => {
    if (!recycleConfirmTarget || scan.active || recycling) return;
    const { paths, duplicateGroup, review } = recycleConfirmTarget;
    if (!duplicateGroup && (!report || review?.status !== 'ready')) return;
    setRecycling(true);
    setErrorMsg(null);
    setRecycleNotice(null);
    setRecycleResults([]);
    try {
      let items: (DuplicateRecycleResult | PathRecycleResult)[];
      if (duplicateGroup) {
        const response = await api.recycleDuplicates(duplicateGroup.keeper, duplicateGroup.candidates);
        items = response.items;
        onSystemUpdated?.(response.system);
      } else if (review?.status === 'ready') {
        const response = await scan.run({ kind: 'recycle_path', path: paths[0], stamp: review.stamp });
        if (!response) return;
        items = [response.item];
        onSystemUpdated?.(response.system);
      } else {
        return;
      }
      const recycled = items.filter((item) => item.status === 'recycled');
      const targets = recycled.map((item) => item.path);
      const movedSize = recycled.reduce((total, item) => total + item.size_bytes, 0);
      if (report) {
        const rootRemoved = targets.some((target) => sameOrBelow(report.root_path, target));
        const withinReport = recycled.filter(({ path }) => sameOrBelow(path, report.root_path));
        let nextTree = report.tree;
        let nextTotalBytes = report.total_bytes;
        let nextTotalFiles = report.total_files;
        let nextTotalDirs = report.total_dirs;
        let nextLargest = report.largest_files;

        for (const item of withinReport) {
          const { path: target, size_bytes } = item;
          const { updated, removedBytes, removedFiles, removedDirs } = removeNodeFromTree(
            nextTree,
            target
          );
          nextTree = updated;
          const deltaBytes = removedBytes > 0 ? removedBytes : size_bytes;
          nextTotalBytes = Math.max(0, nextTotalBytes - deltaBytes);
          const fileCount = 'file_count' in item ? item.file_count : 1;
          const dirCount = 'dir_count' in item ? item.dir_count : 0;
          nextTotalFiles = Math.max(0, nextTotalFiles - (removedFiles || fileCount));
          nextTotalDirs = Math.max(0, nextTotalDirs - (removedDirs || dirCount));
          nextLargest = nextLargest.filter((file) => !sameOrBelow(file.path, target));
        }

        if (rootRemoved || withinReport.length > 0) {
          setReport(rootRemoved ? null : {
            ...report,
            allocation: undefined,
            allocated_view: undefined,
            total_bytes: nextTotalBytes,
            total_files: nextTotalFiles,
            total_dirs: nextTotalDirs,
            tree: { ...nextTree, file_count: nextTotalFiles, dir_count: nextTotalDirs, size_bytes: nextTotalBytes },
            largest_files: nextLargest,
          });
          if (report.allocation?.status === 'measured') {
            setAllocationStale(true);
            setShowAllocated(false);
            setActiveExt(null);
            setZoomStack([report.tree.path]);
            treemapHover.set(null);
          }
        }
        if (rootRemoved || withinReport.length > 0) setSelectedPath(rootRemoved ? null : nextTree.path);
      }

      const wasRecycled = (path: string) => targets.some((target) => sameOrBelow(path, target));
      const staleDuplicates = new Set<string>();
      let keeperUnavailable = false;
      for (const item of items) {
        if (!duplicateGroup || item.status !== 'skipped') continue;
        if (item.reason === 'keeper_unavailable') keeperUnavailable = true;
        if (item.reason !== 'protected' && item.reason !== 'keeper_unavailable' && item.reason !== 'unverifiable') {
          staleDuplicates.add(recyclePathKey(item.path));
        }
      }
      setDupReport((prev) => {
        if (!prev) return prev;
        const nextGroups = prev.groups
          .filter((group) => !keeperUnavailable || group.hash_hex !== duplicateGroup?.hash)
          .map((g) => {
            const keptFiles = g.files.filter((file) => !staleDuplicates.has(recyclePathKey(file.path)) && !wasRecycled(file.path));
            return {
              ...g,
              files: keptFiles,
              wasted_bytes:
                keptFiles.length > 1 ? g.size_bytes * (keptFiles.length - 1) : 0,
            };
          })
          .filter((g) => g.files.length >= 2);
        return {
          ...prev,
          groups: nextGroups,
          total_groups: Math.max(0, prev.total_groups - prev.groups.length + nextGroups.length),
          total_wasted_bytes: Math.max(0, prev.total_wasted_bytes
            - prev.groups.reduce((total, group) => total + group.wasted_bytes, 0)
            + nextGroups.reduce((total, group) => total + group.wasted_bytes, 0)),
        };
      });
      setOrphanDirs((prev) =>
        prev ? prev.filter((entry) => !wasRecycled(entry.path)) : prev
      );

      setZoomStack((prev) => prev.filter((path) => !wasRecycled(path)));
      const skipped = items.filter((item) => item.status === 'skipped').length;
      const failed = items.length - targets.length - skipped;
      setRecycleNotice(lang === 'zh'
        ? `已移入回收站 ${targets.length} 项（逻辑大小 ${formatBytes(movedSize)}），跳过 ${skipped} 项，失败 ${failed} 项。`
        : `Moved ${targets.length} to the Recycle Bin (${formatBytes(movedSize)} logical size), skipped ${skipped}, failed ${failed}.`);
      setRecycleResults(items);
      setRecycleConfirmTarget(null);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setRecycling(false);
    }
  };

  const activateRow = (event: React.KeyboardEvent<HTMLDivElement>, action: () => void) => {
    if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      action();
    }
  };
  const zh = lang === 'zh';
  const sizeLabel = view?.allocated ? (zh ? '实际占用' : 'Allocated') : (zh ? '逻辑大小' : 'Logical size');
  const busy = Boolean(scan.active) || recycling;
  const detailView = leftTab === 'duplicates' || leftTab === 'orphans';
  const advice = useDiskAdvice(selectedNode, visible && !detailView);
  const protectedSelection = preventsDirectRecycle(advice);
  const recycleDisabled = busy || advice?.kind === 'pending' || protectedSelection || selectedNode?.path === report?.tree.path;
  const recycleLabel = protectedSelection ? (zh ? '受保护，无法移入回收站' : 'Protected from recycling')
    : (zh ? '移入回收站' : 'Move to Recycle Bin');
  const duplicates = (
    <div className={styles.sectionBody}>
      <div className={styles.sectionHeader}>
        <div style={{ minWidth: 0, flex: '1 1 220px' }}>
          <div className={styles.line}>
            <DocumentCopy20Regular style={{ color: tokens.colorBrandForeground1 }} />
            <Text weight="semibold">{dupReport
              ? (zh ? '重复文件 · ' : 'Duplicate groups · ') + dupReport.total_groups.toLocaleString()
              : (zh ? '重复文件' : 'Duplicate files')}</Text>
            {dupReport && <Text size={200} style={{ color: tokens.colorNeutralForeground2 }}>
              {zh ? '候选副本逻辑大小 ' : 'Logical size of copies '}{formatBytes(dupReport.total_wasted_bytes)}
              {' · '}{dupReport.elapsed_ms.toLocaleString()} ms
            </Text>}
          </div>
          <Text block truncate wrap={false} size={200} title={dupReport?.root_path ?? report?.root_path}
            style={{ color: tokens.colorNeutralForeground3, marginTop: 4 }}>
            {dupReport?.root_path ?? report?.root_path}
          </Text>
        </div>
        <Button disabled={busy || (!report && !targetPath.trim())} onClick={() => void runDupScan(report?.root_path ?? targetPath)}>
          {dupReport ? (zh ? '重新查重' : 'Rescan duplicates') : (zh ? '开始查重' : 'Find duplicates')}
        </Button>
      </div>
      {!dupReport ? null : dupReport.groups.length === 0 ? (
        <Text style={{ color: tokens.colorNeutralForeground2 }}>
          {zh ? '在 512 KiB 及以上的文件中没有发现重复项。' : 'No duplicates found among files of 512 KiB or larger.'}
        </Text>
      ) : (
        <DuplicateResults lang={lang} groups={dupReport.groups} busy={busy} onReveal={revealPath}
          onRecycle={(group) => {
            const [kept, ...copies] = group.files;
            if (!kept?.stamp) return;
            const candidates = copies.flatMap((file) => file.stamp ? [{ path: file.path, stamp: file.stamp }] : []);
            const paths = candidates.map((file) => file.path);
            if (!paths.length) return;
            setRecycleConfirmTarget({
              paths,
              size_bytes: group.wasted_bytes,
              duplicateGroup: { hash: group.hash_hex, keeper: { path: kept.path, stamp: kept.stamp }, candidates },
              label: lang === 'zh'
                ? `保留最新 (${kept.path})，其余 ${paths.length} 个副本移入回收站`
                : `Keep newest (${kept.path}), recycle ${paths.length} older copies`,
            });
          }}
        />
      )}
    </div>
  );

  return (
    <div className={styles.root}>
      {errorMsg && (
        <MessageBar intent="error">
          <MessageBarBody>{errorMsg}</MessageBarBody>
        </MessageBar>
      )}
      {recycleNotice && (
        <MessageBar intent={recycleResults.some((item) => item.status !== 'recycled') ? 'warning' : 'success'}>
          <MessageBarBody>
            {recycleNotice}
            <Button size="small" appearance="subtle" icon={<Dismiss16Regular />}
              aria-label={zh ? '关闭回收结果' : 'Dismiss results'} onClick={() => setRecycleNotice(null)} />
            <details open={recycleResults.some((item) => item.status !== 'recycled')}>
              <summary>{lang === 'zh' ? '查看每项结果' : 'Show item results'}</summary>
              <ul style={{ maxHeight: 128, overflowY: 'auto', overflowWrap: 'anywhere' }}>
                {recycleResults.map((item, index) => (
                  <li key={`${item.path}-${index}`}>
                    {item.path} · {item.status === 'skipped' ? `${lang === 'zh' ? '已跳过' : 'Skipped'} · ${skipReasons[item.reason][lang]}`
                      : item.status === 'failed' ? `${lang === 'zh' ? '失败' : 'Failed'} · ${item.error}`
                      : lang === 'zh' ? '已移入回收站' : 'Moved to the Recycle Bin'}
                  </li>
                ))}
              </ul>
            </details>
          </MessageBarBody>
        </MessageBar>
      )}

      {!recycleConfirmTarget && (scan.active || scan.cancelled) && (
        <div role="region" aria-label={zh ? '扫描进度' : 'Scan progress'} style={{
          position: 'sticky', top: 0, zIndex: 2, padding: '8px 14px', flexShrink: 0,
          backgroundColor: tokens.colorBrandBackground2, borderRadius: tokens.borderRadiusMedium,
        }}>
          <ScanStatusBar store={scan.statusStore} cancelled={scan.cancelled} cancel={scan.cancel} lang={lang} />
        </div>
      )}

      <DiskScanControls lang={lang} presets={presets} target={targetPath} onTarget={setTargetPath}
        compact={Boolean(report || dupReport)} busy={busy} scanning={scan.active?.kind === 'disk_analysis'}
        measure={measureAllocation} onMeasure={setMeasureAllocation}
        onAnalyze={(path, save) => void runAnalyze(path, save)}
        onDuplicates={(path) => void runDupScan(path)} onHistory={() => setHistory({})}
        onBack={() => {
          setReport(null);
          setDupReport(null);
          setLeftTab('tree');
          setErrorMsg(null);
          setRecycleNotice(null);
          setRecycleResults([]);
        }} />

      {report && view && <DiskUsageSummary report={report} lang={lang} allocated={view.allocated}
        stale={allocationStale} busy={busy} onChange={changeView} onMeasure={() => {
          setMeasureAllocation(true);
          void runAnalyze(report.root_path, false, true);
        }} />}

      {visible && history && (
        <DiskHistoryDialog
          lang={lang}
          initialId={history.initialId}
          targetPath={scanPath(targetPath)}
          onClose={() => setHistory(null)}
          onCapture={(path) => {
            setHistory(null);
            void runAnalyze(path, true);
          }}
          onRule={(id) => {
            setHistory(null);
            onOpenRule(id);
          }}
        />
      )}

      {!report || !view ? (
        dupReport && <div className={styles.paneCard} style={{ flex: '1 0 280px' }}>{duplicates}</div>
      ) : (
        <>
          <div className={styles.tabs}>
            <TabList size="small" selectedValue={leftTab} style={{ flexWrap: 'wrap' }}
              aria-label={zh ? '分析结果' : 'Scan results'}
              onTabSelect={(_, d) => handleSelectLeftTab(d.value as typeof leftTab)}>
              <Tab value="tree">{zh ? '目录树' : 'Folders'}</Tab>
              <Tab value="files">{zh ? '大文件' : 'Largest files'} ({view.largest_files.length})</Tab>
              <Tab value="duplicates">
                {zh ? '重复文件' : 'Duplicates'}{dupReport && ' (' + dupReport.total_groups + ')'}
              </Tab>
              <Tab value="orphans">
                {zh ? '疑似残留' : 'App leftovers'}{orphanDirs && ' (' + orphanDirs.length + ')'}
              </Tab>
            </TabList>
            <Text size={200} truncate wrap={false} title={report.root_path} style={{
              color: tokens.colorNeutralForeground3, minWidth: 0, flex: '1 1 120px', textAlign: 'right',
            }}>{report.root_path}</Text>
          </div>
          <div ref={splitRef} className={mergeClasses(styles.workspaceSplit, detailView && styles.fullWorkspace)}>
            <div className={detailView ? styles.fullPane : styles.topSplit}
              style={detailView ? undefined : { height: topHeightPct + '%' }}>
              {/* Left Pane */}
              <div className={mergeClasses(styles.paneCard, detailView && styles.fullPane)}>
                {leftTab === 'tree' ? (
                  <>
                    <div className={`${styles.tableHeader} ${styles.treeGridCols}`}>
                      <span>{lang === 'zh' ? '名称' : 'Name'}</span>
                      <span aria-hidden />
                      <span style={{ textAlign: 'right' }}>{lang === 'zh' ? '占比' : 'Share'}</span>
                      <span style={{ textAlign: 'right' }}>{sizeLabel}</span>
                      <span style={{ textAlign: 'right' }}>{lang === 'zh' ? '文件' : 'Files'}</span>
                    </div>
                    <VirtualRows
                      className={styles.scrollBody}
                      rows={flatRows}
                      rowHeight={TREE_ROW_HEIGHT}
                      revealIndex={revealTreePath === null ? -1 : flatRows.findIndex(({ node }) => diskNodeKey(node) === revealTreePath)}
                      onReveal={() => setRevealTreePath(null)}
                      renderRow={(row) => {
                        const pct =
                          row.parentBytes > 0
                            ? (row.node.size_bytes / row.parentBytes) * 100
                            : 0;
                        const key = diskNodeKey(row.node);
                        const isSel = selectedPath === key;
                        const partial = partialUsage(row.node);
                        const unknown = partial && !row.node.size_bytes;
                        const shared = isSharedRow(row.node);
                        return (
                          <div
                            key={key}
                            style={{ height: TREE_ROW_HEIGHT, paddingBlock: 4, boxSizing: 'border-box' }}
                            className={`${styles.gridRow} ${styles.treeGridCols} ${
                              isSel ? styles.gridRowSelected : ''
                            }`}
                            role="button" tabIndex={0} aria-pressed={isSel}
                            aria-expanded={row.hasChildren ? row.isExpanded : undefined}
                            onKeyDown={(e) => activateRow(e, () => {
                              setSelectedPath(key);
                              if (row.hasChildren) void toggleExpand(row.node);
                            })}
                            onClick={() => setSelectedPath(key)}
                            onDoubleClick={() => {
                              if (row.node.is_dir && !row.node.is_aggregate) {
                                void toggleExpand(row.node);
                              }
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 4,
                                paddingLeft: Math.min(row.depth * 14, 84),
                                minWidth: 0,
                              }}
                            >
                              {row.hasChildren ? (
                                <span
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void toggleExpand(row.node);
                                  }}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    width: 16,
                                    flexShrink: 0,
                                  }}
                                >
                                  {row.isLoading ? (
                                    <Spinner size="extra-tiny" />
                                  ) : row.isExpanded ? (
                                    <ChevronDown16Regular />
                                  ) : (
                                    <ChevronRight16Regular />
                                  )}
                                </span>
                              ) : (
                                <span style={{ width: 16, flexShrink: 0 }} />
                              )}
                              {row.node.is_dir ? (
                                <Folder16Regular
                                  style={{
                                    color: tokens.colorPaletteDarkOrangeForeground1,
                                    flexShrink: 0,
                                  }}
                                />
                              ) : (
                                <Document16Regular
                                  style={{ color: tokens.colorBrandForeground1, flexShrink: 0 }}
                                />
                              )}
                              <span
                                style={{
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title={row.node.is_aggregate ? diskNodeName(row.node, lang) : row.node.path}
                              >
                                {diskNodeName(row.node, lang)}
                              </span>
                              {partial && <Badge size="small" appearance="tint" color="warning">
                                {unknown ? (zh ? '未知' : 'Unknown') : (zh ? '部分' : 'Partial')}
                              </Badge>}
                              {shared && <Badge size="small" appearance="tint" color="informative">
                                {zh ? '只读' : 'Read-only'}
                              </Badge>}
                              {row.node.is_cache_hint && (
                                <Badge size="small" appearance="tint" color="warning">
                                  {lang === 'zh' ? '缓存' : 'Cache'}
                                </Badge>
                              )}
                            </div>

                            <div
                              style={{
                                height: 7,
                                borderRadius: 3,
                                backgroundColor: tokens.colorNeutralBackground4,
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  width: `${Math.min(100, pct > 0 ? Math.max(1.5, pct) : 0)}%`,
                                  height: '100%',
                                  backgroundColor: row.node.is_cache_hint
                                    ? tokens.colorPaletteDarkOrangeBackground3
                                    : tokens.colorBrandBackground,
                                }}
                              />
                            </div>
                            <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                              {unknown || !row.parentBytes ? '—' : pct.toFixed(1) + '%'}
                            </span>
                            <span
                              style={{
                                textAlign: 'right',
                                fontWeight: 600,
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              {unknown ? '—' : formatBytes(row.node.size_bytes)}
                            </span>
                            <span
                              style={{
                                textAlign: 'right',
                                color: tokens.colorNeutralForeground3,
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              {row.node.file_count.toLocaleString()}
                            </span>
                          </div>
                        );
                      }}
                    />
                  </>
                ) : leftTab === 'files' ? (
                  <>
                    <div className={`${styles.tableHeader} ${styles.largeFileCols}`}>
                      <span>{lang === 'zh' ? '文件路径' : 'File Path'}</span>
                      <span>{lang === 'zh' ? '类型' : 'Ext'}</span>
                      <span style={{ textAlign: 'right' }}>{sizeLabel}</span>
                      <span style={{ textAlign: 'center' }}>{zh ? '操作' : 'Actions'}</span>
                    </div>
                    <div className={styles.scrollBody}>
                      {!view.largest_files.length && <div style={{ padding: 16 }}>
                        <Text>{zh ? '这个位置没有可列出的文件。' : 'No files to list in this location.'}</Text>
                      </div>}
                      {view.largest_files.map((lf, i) => {
                        const selected = selectedNode?.path === lf.path && !selectedNode.is_aggregate;
                        const main = rankedFileSize(lf, view.allocated);
                        const secondary = rankedFileSize(lf, !view.allocated);
                        const flags = [
                          lf.sparse && (zh ? '稀疏' : 'Sparse'),
                          lf.compressed && (zh ? '压缩' : 'Compressed'),
                          (lf.link_count ?? 0) > 1 && (zh ? lf.link_count + ' 个硬链接' : lf.link_count + ' hard links'),
                        ].filter(Boolean).join(' · ');
                        return (
                          <div
                            key={`${lf.path}-${i}`}
                            className={`${styles.gridRow} ${styles.largeFileCols} ${
                              selected ? styles.gridRowSelected : ''
                            }`}
                            aria-current={selected}
                            tabIndex={0} onKeyDown={(e) => activateRow(e, () => selectAndRevealInTree(lf.path))}
                            onClick={() => selectAndRevealInTree(lf.path)}
                          >
                            <div style={{ minWidth: 0, overflow: 'hidden' }} title={lf.path}>
                              <Text block truncate wrap={false} weight="semibold">{lf.name}</Text>
                              <Text block truncate wrap={false} size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                                {lf.path}
                              </Text>
                              {flags && report.allocation?.status === 'measured' && <Text block truncate wrap={false} size={200}
                                title={flags} style={{ color: tokens.colorBrandForeground1 }}>{flags}</Text>}
                            </div>
                            <span title={lf.ext} className={styles.textCrop}>{lf.ext || '—'}</span>
                            <span style={{ textAlign: 'right', fontWeight: 600 }}>
                              {main == null ? '—' : formatBytes(main)}
                              {report.allocation?.status === 'measured' && (
                                <Text block size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                                  {view.allocated ? (zh ? '逻辑大小' : 'Logical size') : (zh ? '实际占用' : 'Allocated')}{' '}
                                  {secondary == null ? '—' : formatBytes(secondary)}
                                </Text>
                              )}
                            </span>
                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 2 }}>
                              <Button
                                size="small"
                                appearance="subtle"
                                icon={<FolderOpen16Regular />}
                                aria-label={(zh ? '定位 ' : 'Reveal ') + lf.name}
                                title={lang === 'zh' ? '在资源管理器中定位' : 'Reveal'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  revealPath(lf.path);
                                }}
                              />
                              {selected ? <Button
                                size="small"
                                appearance="subtle"
                                icon={<Delete16Regular />}
                                disabled={recycleDisabled}
                                aria-label={recycleLabel + ' ' + lf.name}
                                title={recycleLabel}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void prepareRecycle(lf.path, false, report.scan_started_at);
                                }}
                              /> : <Button
                                size="small" appearance="subtle" icon={<Info16Regular />}
                                aria-label={(zh ? '查看归属与操作 ' : 'Show guidance and actions for ') + lf.name}
                                title={zh ? '查看归属与操作' : 'Show guidance and actions'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  selectAndRevealInTree(lf.path);
                                }}
                              />}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : leftTab === 'duplicates' ? duplicates : (
                  <div className={styles.scrollBody} style={{ padding: 16 }}>
                    <div className={styles.sectionHeader}>
                      <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                        <Text block weight="semibold">{zh ? '应用数据目录' : 'App data folders'}
                          {orphanDirs && (zh ? ' · 未匹配 ' + orphanDirs.length + ' 项' : ' · ' + orphanDirs.length + ' unmatched')}
                        </Text>
                        <Text block size={200} style={{ color: tokens.colorNeutralForeground2 }}>
                          {zh ? '检查本机 AppData 和 ProgramData。便携软件也可能使用这些目录，请先核对内容。'
                            : 'Checks AppData and ProgramData on this PC. Portable apps may still use these folders. Verify their contents first.'}
                        </Text>
                      </div>
                      <Button
                        size="small"
                        appearance="outline"
                        disabled={orphanLoading || busy}
                        onClick={() => void runOrphanScan()}
                      >
                        {orphanLoading ? <Spinner size="tiny" /> : lang === 'zh' ? '重新检测' : 'Rescan'}
                      </Button>
                    </div>
                    {orphanLoading ? (
                      <div style={{ display: 'flex', justifyContent: 'center', padding: 30 }}>
                        <Spinner label={lang === 'zh' ? '正在交叉比对 Uninstall 与 AppX 清单...' : 'Cross-checking installed software...'} />
                      </div>
                    ) : !orphanDirs || orphanDirs.length === 0 ? (
                      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                        {lang === 'zh' ? '未发现明显的疑似卸载残留大目录。' : 'No suspected orphaned directories found.'}
                      </Text>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {orphanDirs.map((od) => (
                          <div
                            key={od.path}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 10,
                              flexWrap: 'wrap',
                              padding: '10px 12px',
                              borderRadius: tokens.borderRadiusMedium,
                              backgroundColor: tokens.colorNeutralBackground2,
                            }}
                          >
                            <div style={{ minWidth: 0, flex: '1 1 230px' }}>
                              <div style={{ flexWrap: 'wrap', overflowWrap: 'anywhere', display: 'flex', alignItems: 'center', gap: 6 }}>
                                <Text size={200} weight="semibold">
                                  {od.name}
                                </Text>
                                <Badge size="small" appearance="outline">
                                  {od.scope_label}
                                </Badge>
                                <Badge size="small" appearance="tint" color="warning">
                                  {formatBytes(od.size_bytes)}
                                  {od.size_is_estimate && (lang === 'zh' ? ' · 部分统计' : ' · Partial estimate')}
                                </Badge>
                              </div>
                              <Text
                                size={200}
                                truncate
                                block
                                title={od.path}
                                style={{
                                  fontFamily: tokens.fontFamilyMonospace,
                                  color: tokens.colorNeutralForeground3,
                                }}
                              >
                                {od.path} · {od.file_count.toLocaleString()} {zh ? '个文件' : 'files'} · {od.modified_date}
                              </Text>
                            </div>
                            <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                              <Button
                                size="small"
                                appearance="subtle"
                                icon={<FolderOpen16Regular />}
                                aria-label={(zh ? '定位 ' : 'Reveal ') + od.name}
                                title={zh ? '在资源管理器中定位' : 'Reveal in Explorer'}
                                onClick={() => revealPath(od.path)}
                              />
                              <Button
                                size="small"
                                appearance="outline"
                                icon={<Delete16Regular />}
                                disabled={busy}
                                onClick={() => void prepareRecycle(od.path, true, od.scan_started_at)}
                              >
                                {zh ? '移入回收站' : 'Recycle'}
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

              </div>

              {!detailView && <div className={styles.paneCard}>
                <div className={`${styles.tableHeader} ${styles.extGridCols}`}>
                  <span>{lang === 'zh' ? '扩展名' : 'Ext'}</span>
                  <span aria-hidden />
                  <span>{lang === 'zh' ? '描述' : 'Description'}</span>
                  <span style={{ textAlign: 'right' }}>{sizeLabel}</span>
                  <span style={{ textAlign: 'right' }}>{lang === 'zh' ? '占比' : '%'}</span>
                  <span style={{ textAlign: 'right' }}>{lang === 'zh' ? '文件' : 'Files'}</span>
                </div>
                <div className={styles.scrollBody}>
                  {!view.extensions.length && <div style={{ padding: 16 }}>
                    <Text>{zh ? '暂无文件类型数据。' : 'No file type data.'}</Text>
                  </div>}
                  {view.extensions.map((ext) => {
                    const pct =
                      view.tree.size_bytes > 0 ? (ext.size_bytes / view.tree.size_bytes) * 100 : 0;
                    const isAct = activeExt === ext.ext;
                    return (
                      <div
                        key={ext.ext}
                        className={`${styles.gridRow} ${styles.extGridCols} ${
                          isAct ? styles.gridRowSelected : ''
                        }`}
                        role="button" tabIndex={0} aria-pressed={isAct}
                        title={(zh ? '在下方树图中高亮 ' : 'Highlight on the treemap ') + ext.ext}
                        onKeyDown={(e) => activateRow(e, () => setActiveExt(isAct ? null : ext.ext))}
                        onClick={() => setActiveExt(isAct ? null : ext.ext)}
                      >
                        <span className={styles.textCrop} title={ext.ext} style={{ fontWeight: 600 }}>{ext.ext}</span>
                        <span
                          style={{
                            width: 14,
                            height: 14,
                            borderRadius: 3,
                            background: `linear-gradient(135deg, ${adjustHexColor(
                              ext.color,
                              0.35
                            )}, ${ext.color}, ${adjustHexColor(ext.color, -0.4)})`,
                            border: '1px solid rgba(255,255,255,0.2)',
                            display: 'inline-block',
                          }}
                        />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            color: tokens.colorNeutralForeground2,
                          }}
                        >
                          {pickText(ext.description, lang)}
                        </span>
                        <span
                          style={{
                            textAlign: 'right',
                            fontWeight: 600,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {formatBytes(ext.size_bytes)}
                        </span>
                        <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {view.tree.size_bytes ? pct.toFixed(1) + '%' : '—'}
                        </span>
                        <span
                          style={{
                            textAlign: 'right',
                            color: tokens.colorNeutralForeground3,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {ext.file_count.toLocaleString()}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>}
            </div>

            {!detailView && <>
            <div
              className={styles.resizer}
              role="separator" tabIndex={0} aria-orientation="horizontal"
              aria-valuenow={Math.round(topHeightPct)} aria-valuemin={25} aria-valuemax={78}
              aria-label={zh ? '调整分区高度' : 'Resize panels'}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                e.preventDefault();
                setTopHeightPct((previous) => Math.max(25, Math.min(78, previous + (e.key === 'ArrowUp' ? -5 : 5))));
              }}
              onMouseDown={startResize}
              title={lang === 'zh' ? '上下拖动调整分区高度' : 'Drag to resize panes'}
            >
              <div className={styles.resizerPill} />
            </div>

            {/* Bottom Pane: Full-width 3D Cushion Treemap */}
            <div className={mergeClasses(styles.paneCard, styles.treemapCard)}>
              <div className={styles.treemapToolbar}>
                <div className={styles.line} style={{ flex: '1 1 280px' }}>
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<ArrowUp20Regular />}
                    disabled={zoomStack.length <= 1}
                    onClick={() => setZoomStack((prev) => prev.slice(0, -1))}
                  >
                    {lang === 'zh' ? '上一级' : 'Up'}
                  </Button>
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<ZoomIn16Regular />}
                    disabled={!selectedNode || selectedNode.is_aggregate || !selectedNode.is_dir || selectedNode.path === zoomRootNode?.path}
                    onClick={() => {
                      if (selectedNode && selectedNode.is_dir) {
                        if (selectedNode.children.length > 0) {
                          setZoomStack((prev) => [...prev, selectedNode.path]);
                        } else {
                          void runAnalyze(selectedNode.path, false, view.allocated || measureAllocation);
                        }
                      }
                    }}
                  >
                    {lang === 'zh' ? '聚焦目录' : 'Focus folder'}
                  </Button>
                  {zoomStack.length > 1 && (
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<ZoomOut16Regular />}
                      onClick={() => setZoomStack([report.tree.path])}
                    >
                      {lang === 'zh' ? '重置' : 'Reset'}
                    </Button>
                  )}
                  <Text size={200} truncate wrap={false} title={zoomRootNode?.path} style={{ minWidth: 0, flex: 1, color: tokens.colorNeutralForeground2 }}>
                    {zoomRootNode?.path}
                  </Text>
                </div>

                <div className={styles.line}>
                  {activeExt !== null && (
                    <Button size="small" icon={<Dismiss16Regular />} iconPosition="after"
                      onClick={() => setActiveExt(null)}>
                      {zh ? '取消高亮 ' : 'Clear '}{activeExt}
                    </Button>
                  )}
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    {lang === 'zh'
                      ? '单击定位文件 · 双击聚焦目录'
                      : 'Click to locate · Double-click to zoom'}
                  </Text>
                </div>
              </div>

              <TreemapCanvas
                lang={lang}
                sizeLabel={sizeLabel}
                className={styles.canvasWrap}
                root={zoomRootNode}
                activeExt={activeExt}
                selectedPath={selectedPath}
                extColorMap={extColorMap}
                visible={visible}
                hover={treemapHover}
                onSelect={handleCanvasClick}
                onZoom={handleCanvasDoubleClick}
              />
            </div>
            </>}
          </div>

          {!detailView && <div className={styles.statusBar}>
            <TreemapReadout
              selectedNode={selectedNode}
              sizeLabel={sizeLabel}
              rootPath={view.tree.path}
              extDescMap={extDescMap}
              lang={lang}
            />
            {selectedNode && !selectedNode.is_aggregate && (
              <div className={styles.resultActions}>
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<Copy16Regular />}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(selectedNode.path);
                      setCopiedNotice(true);
                      setTimeout(() => setCopiedNotice(false), 1500);
                    } catch (error) {
                      setErrorMsg(String(error));
                    }
                  }}
                >
                  {copiedNotice
                    ? lang === 'zh'
                      ? '已复制'
                      : 'Copied'
                    : lang === 'zh'
                    ? '复制路径'
                    : 'Copy Path'}
                </Button>
                <Button
                  size="small"
                  appearance="outline"
                  icon={<FolderOpen16Regular />}
                  onClick={() => revealPath(selectedNode.path)}
                >
                  {lang === 'zh' ? '在资源管理器中定位' : 'Reveal'}
                </Button>
                <Button
                  size="small"
                  appearance="secondary"
                  icon={<Delete16Regular />}
                  disabled={recycleDisabled}
                  title={recycleLabel}
                  onClick={() => void prepareRecycle(selectedNode.path, selectedNode.is_dir, report.scan_started_at)}
                >
                  {lang === 'zh' ? '移入回收站' : 'Move to Recycle Bin'}
                </Button>
              </div>
            )}
            {visible && <DiskAdvice item={advice} lang={lang} onOpenRule={onOpenRule} onOpenManager={onOpenManager} />}
          </div>}
        </>
      )}

      <Dialog
        open={visible && Boolean(recycleConfirmTarget)}
        onOpenChange={(_, d) => {
          if (!d.open && !recycling) {
            if (scan.active?.kind === 'recycle_review') scan.cancel();
            setRecycleConfirmTarget(null);
          }
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>
              {lang === 'zh' ? '确认移入系统回收站？' : 'Move to Recycle Bin?'}
            </DialogTitle>
            <DialogContent>
              <Text block>
                {recycleConfirmTarget?.duplicateGroup
                  ? (lang === 'zh' ? '确认后逐项核对内容，仍与保留文件相同的副本才会移入回收站。'
                    : 'Each copy will be compared with the file to keep before it is moved to the Recycle Bin.')
                  : (lang === 'zh'
                    ? '确认后会再次核对目标。内容变化、路径重定向或无法完整读取时会跳过。'
                    : 'The target will be checked again. Changed, redirected, or unreadable items will be skipped.')}
              </Text>
              {recycleConfirmTarget && (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <Text
                    block
                    style={{
                      fontFamily: tokens.fontFamilyMonospace,
                      wordBreak: 'break-all',
                      fontWeight: 600,
                    }}
                  >
                    {recycleConfirmTarget.label}
                  </Text>
                  {(recycleConfirmTarget.duplicateGroup || recycleConfirmTarget.review?.status === 'ready') && (
                    <Text block size={200}>
                      {zh ? '逻辑大小 ' : 'Logical size '}<strong>{formatBytes(recycleConfirmTarget.size_bytes)}</strong>
                      {zh ? ' · 移入回收站后仍会占用磁盘空间。' : ' · Files in the Recycle Bin still take up disk space.'}
                    </Text>
                  )}
                  {recycleConfirmTarget.duplicateGroup && (
                    <div style={{ maxHeight: '32vh', overflowY: 'auto', overflowWrap: 'anywhere' }}>
                      {recycleConfirmTarget.paths.map((p) => (
                        <Text key={p} size={200} block
                          style={{ fontFamily: tokens.fontFamilyMonospace, color: tokens.colorNeutralForeground3 }}>
                          • {p}
                        </Text>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {recycleConfirmTarget && !recycleConfirmTarget.duplicateGroup && (
                <div style={{ marginTop: 8 }}>
                  {recycleConfirmTarget.reviewError ? (
                    <MessageBar intent="error"><MessageBarBody>{recycleConfirmTarget.reviewError}</MessageBarBody></MessageBar>
                  ) : recycleConfirmTarget.review?.status === 'blocked' ? (
                    <MessageBar intent="warning">
                      <MessageBarBody>{skipReasons[recycleConfirmTarget.review.reason][lang]}</MessageBarBody>
                    </MessageBar>
                  ) : recycleConfirmTarget.review?.status === 'ready' ? (
                    <Text size={200}>
                      {lang === 'zh'
                        ? `${recycleConfirmTarget.review.file_count} 个文件 · ${recycleConfirmTarget.review.dir_count} 个目录`
                        : `${recycleConfirmTarget.review.file_count} files · ${recycleConfirmTarget.review.dir_count} folders`}
                    </Text>
                  ) : null}
                </div>
              )}
              {(scan.active?.kind === 'recycle_review' || scan.active?.kind === 'recycle_path') && (
                <div style={{ marginTop: 8 }}>
                  <ScanStatusBar store={scan.statusStore} cancelled={false} cancel={scan.cancel} lang={lang} />
                </div>
              )}
            </DialogContent>
            <DialogActions>
              <Button
                appearance="secondary"
                disabled={recycling}
                onClick={() => {
                  if (scan.active?.kind === 'recycle_review') scan.cancel();
                  setRecycleConfirmTarget(null);
                }}
              >
                {lang === 'zh' ? '取消' : 'Cancel'}
              </Button>
              <Button
                appearance="primary"
                disabled={recycling || Boolean(scan.active)
                  || (!recycleConfirmTarget?.duplicateGroup && recycleConfirmTarget?.review?.status !== 'ready')}
                onClick={confirmRecycle}
              >
                {recycling
                  ? lang === 'zh'
                    ? '移动中...'
                    : 'Moving...'
                  : lang === 'zh'
                  ? '确认移入回收站'
                  : 'Move to Recycle Bin'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
