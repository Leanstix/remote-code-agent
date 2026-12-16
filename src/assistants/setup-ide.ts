import { mkdir, writeFile, realpath } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { claudeDirectory } from './claude-transcript.js';

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export async function setupCodexIde(executable: string) {
  if (process.platform === 'win32') throw new Error('Shared VS Code sessions currently require Linux or macOS.');
  if (!isAbsolute(executable)) throw new Error('Choose the installed Codex executable by absolute path.');
  const binary = await realpath(executable);
  const directory = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'remote-code');
  const target = join(directory, 'codex-shared');
  if (binary === target) throw new Error('Choose the original Codex executable.');
  const entry = fileURLToPath(new URL('../../scripts/codex-shared.cjs', import.meta.url));
  const script = entry;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(target, '#!/bin/sh\nexport NODE_OPTIONS=--max-old-space-size=2560\nexec nice -n 15 ionice -c3 ' + [process.execPath, script, binary].map(quote).join(' ') + ' "$@"\n', { mode: 0o700 });
  return target;
}

// VS Code runs this in place of Claude Code, with Claude Code's own path first. It steps aside whenever it cannot help:
// for short commands, and once this Node or this agent has been moved or removed.
export async function setupClaudeIde() {
  if (process.platform === 'win32') throw new Error('Replying to conversations open in VS Code currently requires Linux or macOS.');
  const directory = join(claudeDirectory(), 'remote-code'), target = join(directory, 'claude-shared');
  const packaged = (path: string) => quote(fileURLToPath(new URL('../../' + path, import.meta.url)));
  const node = quote(process.execPath), script = packaged('scripts/claude-shared.cjs'), built = packaged('dist/assistants/claude-bridge.js');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(target, `#!/bin/sh
case " $* " in
  *" --input-format stream-json "*|*" --input-format=stream-json "*)
    if [ -x ${node} ] && [ -f ${script} ] && [ -f ${built} ]; then exec ${node} ${script} "$@"; fi ;;
esac
exec "$@"
`, { mode: 0o700 });
  return target;
}
