import {
  formatBytes, pickText, type CleanupHistory, type CleanupHistoryRecord,
  type CleanupHistoryRule, type CleanupHistorySample, type CleanupTargetTotals, type Lang,
} from './api';

export type HistoryDays = 7 | 30 | 'all';

export function cleanupTime(iso: string, lang: Lang) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB', { hour12: false })
    : '—';
}

export function cleanupDelta(bytes: number | null) {
  if (bytes === null || !Number.isFinite(bytes)) return '—';
  return (bytes > 0 ? '+' : bytes < 0 ? '−' : '') + formatBytes(Math.abs(bytes));
}

function drive(root: string) {
  return /^[a-z]:\\$/i.test(root) ? root.toUpperCase() : null;
}

function validSize(value: number) {
  return Number.isFinite(value) && value >= 0;
}

function measuredDisk(row: CleanupHistoryRecord) {
  const d = row.disk;
  return d && drive(d.root) && validSize(d.before_bytes) && validSize(d.after_bytes)
    && d.after_bytes - d.before_bytes === d.delta_bytes ? d : null;
}

export function summarizeCleanupHistory(history: CleanupHistory, days: HistoryDays, now = new Date()) {
  // Use local calendar boundaries, including today, even across a DST transition.
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = days === 'all' ? -Infinity : new Date(today).setDate(today.getDate() - days + 1);
  const trendStart = days === 'all' ? new Date(today).setDate(today.getDate() - 29) : start;
  const inRange = (iso: string) => {
    const time = Date.parse(iso);
    return time >= start && time <= now.getTime();
  };
  const records = history.records.filter((row) => inRange(row.recorded_at))
    .sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at));
  const samples = history.samples
    .filter((s) => inRange(s.recorded_at) && Date.parse(s.recorded_at) >= trendStart && drive(s.root) && validSize(s.free_bytes))
    .sort((a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at));

  // Never splice a previous system drive into the current drive's chart or net change.
  const last = samples[samples.length - 1];
  const measured = records.find(measuredDisk);
  const diskRoot = measured?.disk && (!last || Date.parse(measured.recorded_at) > Date.parse(last.recorded_at))
    ? drive(measured.disk.root) : last ? drive(last.root) : null;
  const byDay = new Map<number, CleanupHistorySample>();
  for (const sample of samples) {
    if (drive(sample.root) === diskRoot) {
      byDay.set(new Date(sample.recorded_at).setHours(0, 0, 0, 0), sample);
    }
  }

  const totals = {
    count: records.length, estimatedBytes: 0, deletedBytes: 0, deletedFiles: 0,
    skippedFiles: 0, failedFiles: 0, diskDelta: null as number | null, measuredCount: 0,
  };
  for (const row of records) {
    totals.estimatedBytes += row.estimated_bytes;
    totals.deletedBytes += row.deleted_bytes;
    totals.deletedFiles += row.deleted_files;
    totals.skippedFiles += row.skipped_files;
    totals.failedFiles += row.failed_files;
    const disk = measuredDisk(row);
    if (disk && drive(disk.root) === diskRoot) {
      totals.diskDelta = (totals.diskDelta ?? 0) + disk.delta_bytes;
      totals.measuredCount++;
    }
  }

  // Compare matched file sizes independently of the age threshold for cleanup.
  const growth = history.growth.filter((g) => inRange(g.cleaned_at) && inRange(g.latest_at)
    && Date.parse(g.cleaned_at) <= Date.parse(g.baseline_at) && Date.parse(g.baseline_at) < Date.parse(g.latest_at)
    && validSize(g.baseline_bytes) && validSize(g.latest_bytes) && g.latest_bytes > g.baseline_bytes)
    .map((g) => ({ ...g, delta: g.latest_bytes - g.baseline_bytes }))
    .sort((a, b) => b.delta - a.delta || Date.parse(b.latest_at) - Date.parse(a.latest_at));
  return { days, asOf: now.toISOString(), diskRoot, records, totals, trend: [...byDay.values()], growth };
}

export type CleanupSummary = ReturnType<typeof summarizeCleanupHistory>;
type ExportFormat = 'md' | 'html';

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function markdown(text: string) {
  return escapeHtml(text.replace(/[\r\n\u2028\u2029]+/g, ' ')).replace(/\|/g, '&#124;')
    .replace(/[\\*_\x60[\]~!]/g, '\\$&');
}

// Export a fixed set of fields. Never serialize the history object, custom labels or raw IDs.
export function cleanupHistoryReport(summary: CleanupSummary, lang: Lang, format: ExportFormat) {
  const { days, totals: t, records, trend, growth, asOf, diskRoot } = summary;
  const zh = lang === 'zh';
  const html = format === 'html';
  const title = zh ? '清理历史与效果' : 'Cleanup history and results';
  const period = days === 'all' ? (zh ? '全部记录' : 'All saved records')
    : zh ? `最近 ${days} 天` : `Last ${days} days`;
  const time = (iso: string) => cleanupTime(iso, lang);
  const mode = (admin: boolean) => admin ? (zh ? '管理员' : 'Administrator') : (zh ? '标准用户' : 'Standard user');
  const ruleName = (rule: Pick<CleanupHistoryRule, 'id' | 'name'>) =>
    rule.id && /^clean-\d{3}$/.test(rule.id) ? pickText(rule.name, lang)
      : zh ? '自定义或外部规则' : 'Custom or external rule';
  const count = (n: number) => n.toLocaleString(zh ? 'zh-CN' : 'en-GB');
  const amount = ({ count: n, bytes }: CleanupTargetTotals) => count(n) + ' · ' + formatBytes(bytes);
  const out: string[] = [];
  function heading(level: number, label: string) {
    out.push(html ? `<h${level}>${escapeHtml(label)}</h${level}>` : '#'.repeat(level) + ' ' + markdown(label), '');
  }
  function note(text: string) {
    out.push(html ? '<p>' + escapeHtml(text) + '</p>' : markdown(text), '');
  }
  function table(headers: string[], rows: string[][]) {
    if (!rows.length) {
      note(zh ? '此范围暂无数据。' : 'No data for this period.');
    } else if (html) {
      const row = (cells: string[], tag: 'th' | 'td') =>
        '<tr>' + cells.map((c) => `<${tag}>${escapeHtml(c)}</${tag}>`).join('') + '</tr>';
      out.push('<div><table><thead>', row(headers, 'th'), '</thead><tbody>',
        ...rows.map((r) => row(r, 'td')), '</tbody></table></div>');
    } else {
      const row = (cells: string[]) => '| ' + cells.map(markdown).join(' | ') + ' |';
      out.push(row(headers), row(headers.map(() => '---')), ...rows.map(row), '');
    }
  }
  if (html) out.push(`<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>${title}</title>
<style>
body{font:15px/1.6 system-ui,sans-serif;font-variant-numeric:tabular-nums;background:#fff;color:#192441;max-width:1100px;margin:3rem auto;padding:0 4%}
h1,h2,h3{line-height:1.3;break-after:avoid}h2{border-top:2px solid #dde3f2;padding-top:1.1rem;margin-top:2rem}h3{color:#3946ac}
p{color:#485673}div{overflow:auto}table{font-size:14px;width:100%;border-collapse:collapse}
th,td{text-align:left;padding:.6rem;border-bottom:1px solid #e0e5f0;overflow-wrap:anywhere}th{background:#eff2ff}tr{break-inside:avoid}
@media print{body{margin:0;padding:0}div{overflow:visible}th,td{font-size:9pt;padding:4pt}}
</style></head><body>`);
  heading(1, title);
  note(period + (zh ? ' · 截至 ' : ' · As of ') + time(asOf) + (zh ? '（本地时间）' : ' (local time)'));
  table(zh ? ['清理次数', '核对预估', '已处理项数', '已处理大小', '跳过', '失败', '系统盘可用空间净变化']
    : ['Runs', 'Reviewed estimate', 'Processed items', 'Processed size', 'Skipped', 'Failed', 'Net system space change'],
  [[count(t.count), formatBytes(t.estimatedBytes), count(t.deletedFiles), formatBytes(t.deletedBytes),
    count(t.skippedFiles), count(t.failedFiles), cleanupDelta(t.diskDelta)]]);
  const coverage = [diskRoot?.slice(0, 2), t.measuredCount + '/' + t.count].filter(Boolean).join(' · ');
  note(zh ? `净变化仅累计有实测值的清理前后差额（${coverage} 次），可能受其他程序影响。回收站里的文件仍占用空间。`
    : `Net change sums measured differences during cleanup (${coverage} runs). Other apps can affect it. Recycled items still use disk space.`);

  heading(2, zh ? '系统盘可用空间' : 'System drive free space');
  const trendDays = days === 'all' ? 30 : days;
  note(zh ? `仅列最近 ${trendDays} 天内每天最后一次实测值，跳过没有测量的日期。`
    : `Last observed value on each sampled day within the past ${trendDays} days. Unmeasured days are omitted.`);
  table(zh ? ['测量时间', '系统盘', '可用空间'] : ['Observed', 'Drive', 'Free space'],
    trend.map((s) => [time(s.recorded_at), s.root.slice(0, 2), formatBytes(s.free_bytes)]));

  heading(2, zh ? '缓存再增长' : 'Cache regrowth');
  note(zh ? '以相同权限对比清理后首次与最近一次完整扫描匹配的文件大小，含未到清理期限的缓存。仅列出正增长，规则可能重叠，请勿相加。'
    : 'Positive changes in matched file size between complete scans with the same access, including files below the age limit. Rules may overlap.');
  table(zh ? ['规则', '权限', '清理时间', '首次扫描', '最近扫描', '增量', '最近可清理']
    : ['Rule', 'Access', 'Cleaned', 'Baseline', 'Latest', 'Increase', 'Eligible at last scan'],
  growth.map((g) => [ruleName(g), mode(g.is_admin), time(g.cleaned_at),
    time(g.baseline_at) + ' · ' + formatBytes(g.baseline_bytes), time(g.latest_at) + ' · ' + formatBytes(g.latest_bytes),
    cleanupDelta(g.delta), g.latest_cleanable_bytes == null ? '—' : formatBytes(g.latest_cleanable_bytes)]));

  heading(2, zh ? '清理明细' : 'Cleanup details');
  if (!records.length) note(zh ? '此范围暂无清理记录。' : 'No cleanup runs for this period.');
  for (const row of records) {
    const disk = measuredDisk(row);
    heading(3, time(row.recorded_at) + ' · ' + mode(row.is_admin));
    note([
      (zh ? '核对预估 ' : 'Reviewed estimate ') + formatBytes(row.estimated_bytes),
      (zh ? '已处理 ' : 'Processed ') + amount({ count: row.deleted_files, bytes: row.deleted_bytes }),
      (zh ? '跳过 ' : 'Skipped ') + count(row.skipped_files), (zh ? '失败 ' : 'Failed ') + count(row.failed_files),
    ].join(' · '));
    note((zh ? '系统盘可用空间 ' : 'System drive free space ') + (disk
      ? disk.root.slice(0, 2) + ' ' + formatBytes(disk.before_bytes) + ' → ' + formatBytes(disk.after_bytes)
        + ' (' + cleanupDelta(disk.delta_bytes) + ')' : '—'));
    const hasDirectories = row.rules.some((r) => (r.directories ?? 0) > 0);
    const directoryHeader = hasDirectories ? [zh ? '另移除空目录' : 'Empty folders removed'] : [];
    table(zh ? ['规则', '核对预估', '已处理', '永久删除', '移入回收站', '卸载驱动', ...directoryHeader, '跳过', '失败']
      : ['Rule', 'Estimate', 'Processed', 'Deleted permanently', 'Recycled', 'Drivers removed', ...directoryHeader, 'Skipped', 'Failed'],
    row.rules.map((r) => [ruleName(r), formatBytes(r.estimated_bytes), amount({ count: r.deleted_files, bytes: r.deleted_bytes }),
      amount(r.actions.permanent_delete), amount(r.actions.recycle), amount(r.actions.remove_driver),
      ...(hasDirectories ? [count(r.directories ?? 0)] : []), count(r.skipped_files), count(r.failed_files)]));
  }
  if (html) out.push('</body></html>');
  return out.join('\n');
}

export function downloadCleanupHistory(summary: CleanupSummary, lang: Lang, format: ExportFormat) {
  const type = format === 'html' ? 'text/html' : 'text/markdown';
  const blob = new Blob([cleanupHistoryReport(summary, lang, format)], { type: type + ';charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'dismnext-cleanup-' + summary.asOf.slice(0, 19).replace(/[^0-9-]/g, '-') + 'Z.' + format;
  try {
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}
