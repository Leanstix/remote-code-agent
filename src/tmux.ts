import { execFile as execute } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execute);
async function tmux(args: string[]) {
  try {
    return (await execFile('tmux', args, { maxBuffer: 1_000_000, timeout: 5000 })).stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('Install tmux on Linux or macOS, or run the agent inside WSL.');
    }
    throw new Error('tmux could not access the selected pane. Check that it is still running.');
  }
}

export type Pane = { id: string; serverPid: string; panePid: string; session: string; title: string; command: string };
export async function listPanes(): Promise<Pane[]> {
  const text = await tmux(['list-panes', '-a', '-F', '#{pane_id}\t#{pid}\t#{pane_pid}\t#{session_name}\t#{pane_current_command}\t#{pane_title}']);
  return text.trimEnd().split('\n').filter(Boolean).map(line => {
    const [id, serverPid, panePid, session, command, ...title] = line.split('\t');
    return { id, serverPid, panePid, session, title: title.join(' '), command };
  });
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
  if (!text || text.length > 8000 || /[\x00-\x1f\x7f]/.test(text)) {
    throw new Error('Send one line of plain text at a time');
  }
  await samePane(pane);
  await tmux(['send-keys', '-t', pane.id, '-l', '--', text]);
  if (enter) await tmux(['send-keys', '-t', pane.id, 'Enter']);
}

export async function sendKey(pane: Pane, key: string) {
  const keys = ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'Space', 'C-c'];
  if (!keys.includes(key)) throw new Error('Unsupported terminal key');
  await samePane(pane);
  await tmux(['send-keys', '-t', pane.id, key]);
}
