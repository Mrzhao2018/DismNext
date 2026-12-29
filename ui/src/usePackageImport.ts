import { useEffect, useRef, useState } from 'react';
import type { Lang } from './api';
import { readPackageHints } from './windowsAppsCsv';

export function usePackageImport(lang: Lang) {
  const zh = lang === 'zh';
  const fileInput = useRef<HTMLInputElement>(null);
  const reader = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false);
  useEffect(() => () => reader.current?.abort(), []);

  async function read(file: File) {
    if (reader.current) return;
    const controller = new AbortController();
    reader.current = controller;
    setReading(true);
    let names: string[];
    try {
      names = await readPackageHints(file, controller.signal);
    } catch {
      if (controller.signal.aborted) return;
      throw new Error(zh ? '请检查文件是否可读取，并使用 WinDirStat 导出的 UTF-8 CSV。'
        : 'Check that the file is readable and use a UTF-8 CSV exported by WinDirStat.');
    } finally {
      reader.current = null;
      setReading(false);
    }
    if (controller.signal.aborted) return;
    if (!names.length) throw new Error(zh ? 'CSV 中没有可匹配的 WindowsApps 包名。' : 'No WindowsApps package names found in the CSV.');
    return names;
  }

  return { reading, fileInput, read, abort: () => reader.current?.abort() };
}
