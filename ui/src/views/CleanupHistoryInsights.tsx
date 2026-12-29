import { useState } from 'react';
import { Badge, Button, Text } from '@fluentui/react-components';
import {
  ArrowTrendingLines20Regular, ArrowTrending20Regular, ChevronLeft16Regular, ChevronRight16Regular, History24Regular,
} from '@fluentui/react-icons';
import { type CleanupHistorySample, type Lang, formatBytes, pickText } from '../api';
import { type CleanupSummary, cleanupDelta, cleanupTime } from '../cleanupHistory';

function localDay(iso: string) {
  const d = new Date(iso);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
}

// Keep calendar gaps in proportion. Never draw across a day without a sample.
export function HistoryTrend({ trend, lang }: { trend: CleanupHistorySample[]; lang: Lang }) {
  const zh = lang === 'zh';
  const [selected, setSelected] = useState<string>();
  const active = trend.find((s) => s.recorded_at === selected) ?? trend[trend.length - 1];
  if (!active) return <div className="ch-placeholder">
    {zh ? '扫描清理规则或执行清理后，这里会显示系统盘可用空间。'
      : 'Scan cleanup rules or run a cleanup to start tracking free space.'}
  </div>;
  const days = trend.map((p) => localDay(p.recorded_at));
  const values = trend.map((p) => p.free_bytes);
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = days[days.length - 1] - days[0];
  const points = trend.map((p, i) => ({
    ...p,
    x: span ? (days[i] - days[0]) / span * 100 : 50,
    y: max > min ? 12 + (max - p.free_bytes) / (max - min) * 76 : 50,
  }));
  const date = (point: CleanupHistorySample) => new Date(point.recorded_at)
    .toLocaleDateString(zh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' });
  return <>
    <div className="ch-inline ch-split">
      <strong className="ch-amount">{formatBytes(active.free_bytes)}</strong>
      <time dateTime={active.recorded_at} className="ch-note">{cleanupTime(active.recorded_at, lang)}</time>
    </div>
    <div className="ch-chart" role="group" aria-label={zh ? '每日最后一次系统盘可用空间观测' : 'Last free space observation each day'}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" width="100%" height="100%" aria-hidden="true">
        {[12, 50, 88].map((y) => <line key={y} x1="0" x2="100" y1={y} y2={y} strokeDasharray="3 4"
          vectorEffect="non-scaling-stroke" stroke="var(--colorNeutralStroke2)" />)}
        {points.map((p, i) => i > 0 && days[i] - days[i - 1] === 1 && <line key={p.recorded_at}
          x1={points[i - 1].x} y1={points[i - 1].y} x2={p.x} y2={p.y}
          vectorEffect="non-scaling-stroke" stroke="currentColor" strokeWidth="2" />)}
      </svg>
      {points.map((p) => {
        const label = cleanupTime(p.recorded_at, lang) + ' · ' + formatBytes(p.free_bytes);
        const select = () => setSelected(p.recorded_at);
        return <button type="button" className="ch-point" key={p.recorded_at} title={label} aria-label={label}
          aria-pressed={active.recorded_at === p.recorded_at}
          onFocus={select} onClick={select} onMouseEnter={select}
          style={{ left: p.x + '%', top: p.y + '%' }} />;
      })}
    </div>
    <div className="ch-inline ch-split ch-note">
      {span > 0 && <span>{date(trend[0])}</span>}
      <span>{span ? (zh ? '每天取最后一次实测' : 'Last reading each day')
        : (zh ? '已记录一天，跨日扫描可查看趋势' : 'Scan on another day to see a trend.')}</span>
      {span > 0 && <span>{date(trend[trend.length - 1])}</span>}
    </div>
  </>;
}

export function CleanupHistoryInsights({ summary, lang }: { summary: CleanupSummary; lang: Lang }) {
  const zh = lang === 'zh';
  const { totals, trend, growth, diskRoot } = summary;
  const [growthPage, setGrowthPage] = useState(0);
  const pageCount = Math.ceil(growth.length / 2);
  const page = Math.max(0, Math.min(growthPage, pageCount - 1));
  const { count, deletedFiles, skippedFiles, failedFiles, estimatedBytes, deletedBytes, diskDelta, measuredCount } = totals;
  const metrics = [
    [zh ? '清理次数' : 'Cleanups', count.toLocaleString(),
      zh ? `跳过 ${skippedFiles} 项 · 失败 ${failedFiles} 项` : `${skippedFiles} skipped · ${failedFiles} failed`],
    [zh ? '核对时预估' : 'Reviewed estimate', formatBytes(estimatedBytes),
      zh ? '已确认的清理计划' : 'Confirmed plans'],
    [zh ? '已处理大小' : 'Processed', formatBytes(deletedBytes),
      zh ? `${deletedFiles.toLocaleString()} 项 · 所有磁盘` : `${deletedFiles.toLocaleString()} items · all drives`],
    [zh ? '系统盘可用空间净变化' : 'Net free space change', cleanupDelta(diskDelta),
      zh ? `清理期间实测 ${measuredCount}/${count} 次` : `${measuredCount} of ${count} runs measured`],
  ];
  return <>
    <div className="ch-metrics">
      {metrics.map(([title, value, hint]) => <div key={title}>
        <span>{title}</span><strong>{value}</strong><span className="ch-note">{hint}</span>
      </div>)}
    </div>
    <div className="ch-panels">
      <section className="ch-panel">
        <h3><ArrowTrendingLines20Regular />{zh ? '系统盘可用空间' : 'System drive free space'}
          {diskRoot && <Badge appearance="tint" color="brand">{diskRoot}</Badge>}
        </h3>
        <HistoryTrend trend={trend} lang={lang} />
      </section>
      <section className="ch-panel">
        <div className="ch-inline ch-split">
          <h3><ArrowTrending20Regular />{zh ? '缓存再增长' : 'Cache regrowth'}</h3>
          {pageCount > 1 && <div className="ch-inline ch-note">
            <Button size="small" appearance="subtle" icon={<ChevronLeft16Regular />} disabled={page === 0}
              aria-label={zh ? '上一页缓存' : 'Previous caches'} onClick={() => setGrowthPage(page - 1)} />
            <span aria-live="polite">{page + 1} / {pageCount}</span>
            <Button size="small" appearance="subtle" icon={<ChevronRight16Regular />} disabled={page + 1 >= pageCount}
              aria-label={zh ? '下一页缓存' : 'Next caches'} onClick={() => setGrowthPage(page + 1)} />
          </div>}
        </div>
        {!growth.length ? <div className="ch-placeholder">
          <History24Regular />
          <Text weight="semibold">{zh ? '暂无可比较的增长记录' : 'No cache growth to compare'}</Text>
          <Text size={200}>{zh ? '清理后，用相同权限扫描同一缓存规则两次。如有增长，这里会显示增量。'
            : 'After cleanup, scan the same cache rule twice with the same access level. Increases will appear here.'}</Text>
        </div> : <>
          <div className="ch-growth">
            {growth.slice(page * 2, page * 2 + 2).map((row) => <div className="ch-growth-row" key={row.id + String(row.is_admin)}>
              <div className="ch-inline ch-split">
                <span>{pickText(row.name, lang)} {row.is_admin && <Badge size="small" appearance="tint" color="informative">
                  {zh ? '管理员' : 'Admin'}</Badge>}</span>
                <strong>{cleanupDelta(row.delta)}</strong>
              </div>
              <div className="ch-meter"><div style={{ width: (row.delta / growth[0].delta * 100) + '%' }} /></div>
              <div className="ch-inline ch-split ch-note">
                <span>{formatBytes(row.baseline_bytes)} → {formatBytes(row.latest_bytes)}</span>
                <span>{zh ? '当前可清理 ' : 'Eligible now '}{row.latest_cleanable_bytes == null ? '—' : formatBytes(row.latest_cleanable_bytes)}</span>
              </div>
              <div className="ch-note">{cleanupTime(row.baseline_at, lang)} → {cleanupTime(row.latest_at, lang)}</div>
            </div>)}
          </div>
          <span className="ch-note">{zh ? '对比清理后首次和最近一次完整扫描匹配的文件大小，含未到清理期限的缓存。规则可能重叠，增量不能相加。'
            : 'Matched size on the first and latest complete scans includes newer files below the age limit. Rules may overlap.'}</span>
        </>}
      </section>
    </div>
  </>;
}
