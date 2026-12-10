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

export type Pane = { id: string; session: string; title: string; command: string };
export async function listPanes(): Promise<Pane[]> {
  const text = await tmux(['list-panes', '-a', '-F', '#{pane_id}\t#{session_name}\t#{pane_title}\t#{pane_current_command}']);
  return text.trimEnd().split('\n').filter(Boolean).map(line => {
    const [id, session, title, command] = line.split('\t');
    return { id, session, title, command };
  });
}

export async function selectPane(id: string) {
  if (!/^%\d+$/.test(id)) throw new Error('Select an exact pane ID from remote-code panes, such as %0');
  const pane = (await listPanes()).find(pane => pane.id === id);
  if (!pane) throw new Error('Selected pane is no longer available');
  return pane;
}

export async function capturePane(id: string) {
  return (await tmux(['capture-pane', '-p', '-t', id])).slice(-65_536);
}

export async function sendInput(id: string, text: string, enter: boolean) {
  if (!text || text.length > 8000 || /[\x00-\x1f\x7f]/.test(text)) {
    throw new Error('Send one line of plain text at a time');
  }
  await selectPane(id);
  await tmux(['send-keys', '-t', id, '-l', '--', text]);
  if (enter) await tmux(['send-keys', '-t', id, 'Enter']);
}
