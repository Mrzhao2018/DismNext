import { expect, it } from 'vitest';
import { destinations, sections } from './navigation';

it('lists each page once before the four shortcuts when opening search', () => {
  for (const lang of ['zh', 'en'] as const) {
    const entries = destinations(lang, '  ');
    expect(entries.map((item) => item.id)).toEqual([
      ...sections.flatMap((section) => [...section.tabs]), 'developer', 'apps', 'components', 'windows_apps',
    ]);
    expect(new Set(entries.map((item) => item.name)).size).toBe(16);
  }
});

it('searches localized names, aliases and common tool names together', () => {
  for (const lang of ['zh', 'en'] as const) {
    expect(destinations(lang, '  sDk  python ')[0]).toMatchObject({ id: 'components', page: 'appx' });
    expect(destinations(lang, 'windowsapps')[0]).toMatchObject({ id: 'windows_apps', page: 'appx' });
    expect(destinations(lang, '缓存 PNPM')[0]).toMatchObject({ id: 'developer', page: 'cleanup' });
    expect(destinations(lang, 'cache steam')[0]).toMatchObject({ id: 'apps', page: 'cleanup' });
    expect(destinations(lang, '查重')[0].id).toBe('diskmap');
    expect(destinations(lang, '应用空间 Codex')[0].id).toBe('appspace');
    expect(destinations(lang, 'winsxs installer')[0].id).toBe('systemspace');
    expect(destinations(lang, 'registry 回滚')[0].id).toBe('snapshots');
    expect(destinations(lang, 'noSuchTool')).toEqual([]);
  }
});
