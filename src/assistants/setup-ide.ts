import { mkdir, writeFile, realpath } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

export async function setupCodexIde(executable: string) {
  if (process.platform === 'win32') throw new Error('Shared VS Code sessions currently require Linux or macOS.');
  if (!isAbsolute(executable)) throw new Error('Choose the installed Codex executable by absolute path.');
  const binary = await realpath(executable);
  const directory = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'remote-code');
  const target = join(directory, 'codex-shared');
  if (binary === target) throw new Error('Choose the original Codex executable.');
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const entry = fileURLToPath(new URL('../../scripts/codex-shared.cjs', import.meta.url));
  const script = entry;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(target, '#!/bin/sh\nexport NODE_OPTIONS=--max-old-space-size=2560\nexec nice -n 15 ionice -c3 ' + [process.execPath, script, binary].map(quote).join(' ') + ' "$@"\n', { mode: 0o700 });
  return target;
}
