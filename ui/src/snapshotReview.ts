import type { Lang, RegistryState, RestoreEntry } from './api';

export function reviewSummary(entries: readonly RestoreEntry[], confirmed: boolean) {
  const counts = { ready: 0, unchanged: 0, conflict: 0, unverified: 0 };
  for (const entry of entries) counts[entry.status]++;
  const changes = counts.ready + counts.unverified;
  return {
    ...counts,
    changes,
    canRestore: changes > 0 && counts.conflict === 0 && (!counts.unverified || confirmed),
  };
}

export function describeState(state: RegistryState | null, lang: Lang): string {
  const zh = lang === 'zh';
  if (state === null) return zh ? '未记录' : 'Not recorded';
  if (state.kind === 'missing') return zh ? '不存在' : 'Absent';
  if (state.kind === 'value') return state.display;
  const counts = zh
    ? `${state.values} 个值、${state.subkeys} 个子键`
    : `${state.values} values, ${state.subkeys} subkeys`;
  return `${counts} · #${state.digest.slice(0, 8)}`;
}
