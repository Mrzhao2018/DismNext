import { formatBytes, type DiskChange, type DiskComparison, type DiskHistoryItem, type Lang } from './api';
import { recyclePathKey } from './diskAnalysis';

// Keep the service order even when two scans have identical local timestamps.
// An elevated and an unelevated scan can share a path, but never a root_id.
export function selectHistory(
  items: readonly DiskHistoryItem[], targetPath: string, afterId?: string, beforeId?: string
) {
  const groups = new Map<string, DiskHistoryItem[]>();
  for (const item of items) {
    const group = groups.get(item.root_id);
    if (group) group.push(item);
    else groups.set(item.root_id, [item]);
  }

  const target = recyclePathKey(targetPath.trim());
  const after: DiskHistoryItem | undefined = items.find((item) => item.id === afterId)
    ?? items.find((item) => recyclePathKey(item.root_path) === target)
    ?? (items.length ? items[0] : undefined);
  const history = after ? groups.get(after.root_id) ?? [] : [];
  const earlier = after ? history.slice(history.indexOf(after) + 1) : [];
  const before = earlier.find((item) => item.id === beforeId) ?? (earlier.length ? earlier[0] : undefined);
  return { groups, history, earlier, before, after };
}

export function historyTime(item: DiskHistoryItem, lang: Lang) {
  const date = new Date(item.recorded_at);
  if (!Number.isFinite(date.valueOf())) return item.recorded_at;
  return date.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB', { hour12: false });
}

export function changeLabel(value: number) {
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return sign + formatBytes(Math.abs(value));
}

export function changeDescription(row: DiskChange, lang: Lang) {
  if (row.after_bytes === null) return lang === 'zh' ? '本次未见' : 'Not seen now';
  if (row.created_since) return lang === 'zh' ? '期间创建' : 'Created since';
  if (row.before_bytes === null) return lang === 'zh' ? '本次出现' : 'Newly seen';
  return changeLabel(row.after_bytes - row.before_bytes);
}

// For ranking only, place newly seen and missing paths by the size observed.
// The difference between a measured zero and a missing sample stays visible.
export function changeRank(row: DiskChange) {
  return (row.after_bytes ?? 0) - (row.before_bytes ?? 0);
}

export function sortedChanges(rows: readonly DiskChange[], decreasesFirst = false) {
  const direction = decreasesFirst ? -1 : 1;
  return [...rows].sort((a, b) =>
    direction * (changeRank(b) - changeRank(a)) || a.path.localeCompare(b.path));
}

export function trendSeries(
  history: readonly DiskHistoryItem[],
  points?: readonly { id: string; bytes: number | null }[]
) {
  const samples = points && new Map(points.map(({ id, bytes }) => [id, bytes]));
  return [...history].reverse().map((item) => ({
    item,
    bytes: samples ? (samples.get(item.id) ?? null) : item.total_bytes,
  }));
}

export function historyAbsolutePath(root: string, relative: string) {
  const base = root.replace(/\//g, '\\');
  const parts = relative.split(/[\\/]/);
  if (!/^[a-z]:\\/i.test(base) || parts.some((p) =>
    !p || p.endsWith('.') || p.endsWith(' ') || p.includes(':') || /[\r\n]/.test(p))) return null;
  return base.replace(/\\+$/, '') + '\\' + parts.join('\\');
}

export function comparisonWarnings(data: DiskComparison, lang: Lang) {
  const zh = lang === 'zh';
  const notes = [
    zh ? '按逻辑大小比较。父目录已包含子目录，请勿将各行相加。'
      : 'Sizes are logical. Parent folders include their children, so do not add the rows.',
    zh ? '「未见」表示该次扫描没有记录此路径。新上榜大文件可能刚达到 100 MiB。「期间创建」依据 Windows 文件创建时间判断。'
      : 'Not seen means the scan did not record that path. Newly listed files may have just reached 100 MiB. Created since uses the Windows creation time.',
  ];
  const { before, after } = data;
  if (before.unreadable || after.unreadable) notes.push(zh
    ? '无法读取的项目可能影响对比结果。上次 ' + before.unreadable + ' 项，本次 ' + after.unreadable + ' 项。'
    : 'Unreadable entries may affect the comparison. Earlier ' + before.unreadable + ', later ' + after.unreadable + '.');
  if (data.directory_changes > data.directories.length || data.large_file_changes > data.large_files.length) {
    notes.push(zh
      ? '列表按变化大小截取，目录增长和减少各最多 300 项，新上榜大文件最多 300 项。'
      : 'The lists show up to 300 growing folders, 300 shrinking folders and 300 newly listed large files, ranked by size.');
  }
  return notes;
}

// Treat recorded names as data, even if a name contains Markdown or HTML.
function cell(value: string) {
  return value.replace(/[\r\n]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/\|/g, '&#124;').replace(/[\\*_\x60[\]~!]/g, '\\$&');
}

export function diskComparisonMarkdown(data: DiskComparison, lang: Lang) {
  const zh = lang === 'zh';
  const { before, after } = data;
  const size = (bytes: number | null) => bytes === null ? (zh ? '未见' : 'Not seen') : formatBytes(bytes);
  const mode = after.is_admin ? (zh ? '管理员' : 'Administrator') : (zh ? '标准用户' : 'Standard user');
  const lines = [
    zh ? '# 磁盘变化对比' : '# Disk usage comparison', '',
    cell(after.root_path) + ' · ' + mode, '',
    (zh ? '**逻辑大小变化** ' : '**Logical size change** ') + changeLabel(after.total_bytes - before.total_bytes), '',
    zh ? '| 扫描时间 | 逻辑大小 | 文件数 | 目录数 | 无法读取 |' : '| Scan time | Logical size | Files | Folders | Unreadable |',
    '|---|---:|---:|---:|---:|',
    ...[before, after].map((scan) => '| ' + [
      cell(historyTime(scan, lang)), size(scan.total_bytes), scan.total_files, scan.total_dirs, scan.unreadable,
    ].join(' | ') + ' |'), '',
    ...comparisonWarnings(data, lang).map((text) => '- ' + text), '',
  ];

  function section(title: string, rows: DiskChange[], total: number) {
    lines.push('## ' + title + ' (' + rows.length + '/' + total + ')', '');
    if (!rows.length) {
      lines.push(zh ? '没有符合条件的记录。' : 'No matching entries.', '');
      return;
    }
    lines.push(
      zh ? '| 相对路径 | 上次 | 本次 | 变化 | 相关规则 |' : '| Relative path | Earlier | Later | Change | Related rule |',
      '|---|---:|---:|---:|---|'
    );
    for (const row of sortedChanges(rows)) {
      lines.push('| ' + [cell(row.path), size(row.before_bytes), size(row.after_bytes),
        changeDescription(row, lang), cell(row.rule_id ?? '—')].join(' | ') + ' |');
    }
    lines.push('');
  }

  section(zh ? '目录变化' : 'Folder changes', data.directories, data.directory_changes);
  section(zh ? '新上榜大文件（≥ 100 MiB）' : 'Newly listed files (≥ 100 MiB)', data.large_files, data.large_file_changes);
  return lines.join('\n');
}
