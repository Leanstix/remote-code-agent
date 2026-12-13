import { execFile as execute } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { shortcut, textInput } from './desktop/input.js';
import { TemporaryCaptureError } from './source.js';

const execFile = promisify(execute);
async function tmux(args: string[]) {
  try {
    // -u keeps field separators and Unicode intact when the agent starts without a UTF-8 locale.
    return (await execFile('tmux', ['-u', ...args], { maxBuffer: 1_000_000, timeout: 5000 })).stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('Install tmux on Linux or macOS, or run the agent inside WSL.');
    }
    const { killed, code } = error as { killed?: boolean; code?: string };
    if (killed || ['EAGAIN', 'ENOMEM', 'EMFILE', 'ENFILE'].includes(code ?? '')) {
      throw new TemporaryCaptureError('tmux did not respond in time. Check the terminal before sending again.');
    }
    throw new Error('tmux could not access the selected pane. Check that it is still running.');
  }
}

export type Pane = { id: string; serverPid: string; panePid: string; session: string; title: string; command: string };
export async function listPanes(): Promise<Pane[]> {
  const text = await tmux(['list-panes', '-a', '-f', '#{!=:#{@remote-code-share},1}', '-F', '#{pane_id}\t#{pid}\t#{pane_pid}\t#{session_name}\t#{pane_current_command}\t#{pane_title}']);
  return text.trimEnd().split('\n').filter(Boolean).map(line => {
    const [id, serverPid, panePid, session, command, ...title] = line.split('\t');
    return { id, serverPid, panePid, session, title: title.join(' '), command };
  });
}

export async function startPaneShare(paneId: string, command: string[], config: string) {
  const pane = await selectPane(paneId);
  const session = (await tmux(['display-message', '-p', '-t', pane.id, '#{session_id}'])).trim();
  if (!/^\$\d+$/.test(session)) throw new Error('Could not find the selected pane’s tmux session');
  const window = (await tmux([
    'new-window', '-dP', '-F', '#{window_id}', '-t', `${session}:`, '-c', process.cwd(),
    '-n', `Remote Code share ${pane.id}`, '-e', `REMOTE_CODE_CONFIG=${config}`, '--', ...command,
  ])).trim();
  if (!/^@\d+$/.test(window)) throw new Error('Could not identify the Remote Code sharing window');
  await tmux(['set-option', '-w', '-t', window, '@remote-code-share', '1']);
  return window;
}

export async function selectPane(id: string) {
  if (!/^%\d+$/.test(id)) throw new Error('Select an exact pane ID from remote-code panes, such as %0');
  const pane = (await listPanes()).find(pane => pane.id === id);
  if (!pane) throw new Error('Selected pane is no longer available');
  return pane;
}

async function samePane(pane: Pane) {
  const current = await selectPane(pane.id);
  if (current.serverPid !== pane.serverPid || current.panePid !== pane.panePid) {
    throw new Error('The selected terminal was replaced. Select it again to share it.');
  }
}

export async function capturePane(pane: Pane) {
  await samePane(pane);
  return (await tmux(['capture-pane', '-p', '-t', pane.id])).slice(-65_536);
}

export async function sendInput(pane: Pane, text: string, enter: boolean) {
  const value = textInput({ type: 'input', text });
  await samePane(pane);
  const buffer = 'remote-code-' + randomUUID();
  try {
    await tmux(['set-buffer', '-b', buffer, '--', value]);
    await samePane(pane);
    await tmux(['paste-buffer', '-r', '-p', '-d', '-b', buffer, '-t', pane.id]);
  } finally {
    await tmux(['delete-buffer', '-b', buffer]).catch(() => {});
  }
  if (enter) { await samePane(pane); await tmux(['send-keys', '-t', pane.id, 'Enter']); }
}

export async function sendKey(pane: Pane, key: string, modifiers: string[] = []) {
  const value = shortcut({ type: 'key', key, modifiers: modifiers as ('Control' | 'Alt' | 'Shift' | 'Meta' | 'Primary')[] }, 'linux');
  if (value.modifiers.includes('Meta')) throw new Error('The terminal does not support the desktop Meta key. Use Alt or Control.');
  const names: Record<string, string> = { PageUp: 'PPage', PageDown: 'NPage', Backspace: 'BSpace', Delete: 'DC', Insert: 'IC' };
  const prefixes: Record<string, string> = { Control: 'C', Alt: 'M', Shift: 'S' };
  const name = names[value.key] ?? (/^[A-Z]$/.test(value.key) ? value.key.toLowerCase() : value.key);
  const encoded = [...value.modifiers.map(modifier => prefixes[modifier]), name].join('-');
  await samePane(pane);
  await tmux(['send-keys', '-t', pane.id, encoded]);
}
