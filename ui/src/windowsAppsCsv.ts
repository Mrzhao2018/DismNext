// Read just the first field of WinDirStat's package-directory rows. Never send
// the CSV, user paths, sizes, or any other file metadata to the desktop host.
const directory = /^"?[a-z]:\\Program Files\\WindowsApps\\([a-z0-9.-]{3,50}_(?:\d{1,5}\.){3}\d{1,5}_(?:x86|x64|arm|arm64|neutral|x86a64)__[a-z0-9]{13})"?[,;\t]/i;

export async function readPackageHints(file: File, signal?: AbortSignal): Promise<string[]> {
  const reader = file.stream().getReader();
  const decoder = new TextDecoder();
  const names = new Set<string>();
  let tail = '';
  const accept = (line: string) => {
    const match = directory.exec(line);
    if (match) names.add(match[1]);
    if (names.size > 4096) throw new Error('Too many package names');
  };
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (tail + decoder.decode(value, { stream: true })).split('\n');
      // Only the start of the current row is needed, even for corrupt input.
      tail = lines.pop()!.slice(0, 256);
      for (const line of lines) accept(line);
    }
    signal?.throwIfAborted();
    accept(tail + decoder.decode());
    return [...names];
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}
