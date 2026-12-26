import { expect, it } from 'vitest';
import { readPackageHints } from './windowsAppsCsv';

const pkg = 'Demo.App_1.2.3.4_x64__123456789abcd';
const root = 'C:\\Program Files\\WindowsApps\\';
function upload(text: string) {
  const bytes = new TextEncoder().encode(text);
  return { stream: () => new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 19) controller.enqueue(bytes.slice(i, i + 19));
      controller.close();
    },
  }) } as File;
}

it('reads only unique package directory names across CSV chunks', async () => {
  const rows = ['\uFEFF"名称","文件"', '"' + root + pkg + '",1', root + pkg + ',1',
    root + pkg + '\\private.txt,3', root + '..\\' + pkg + ',2',
    root + pkg.replace('__', '_zh-cn_') + ',3', 'C:\\Other\\' + pkg + ',4',
    '="bad",5', 'x'.repeat(2000) + root + pkg + ',6', root + pkg.replace('x64', 'x86') + ';7'];
  expect(await readPackageHints(upload(rows.join('\r\n')))).toEqual([pkg, pkg.replace('x64', 'x86')]);
});

it('aborts without sending a partial list', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(readPackageHints(upload(root + pkg + ',1'), controller.signal))
    .rejects.toHaveProperty('name', 'AbortError');
});
