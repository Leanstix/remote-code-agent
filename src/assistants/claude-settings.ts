import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { depth, setting, type Chosen, type Option, type Setting } from './settings.js';

// Running without any checks is deliberately not offered to someone who is away from the computer.
export const claudePermissions: Option[] = [
  { value: 'default', label: 'Ask first', about: 'Asks before it runs commands or changes files.' },
  { value: 'acceptEdits', label: 'Allow edits', about: 'Changes files in the project without asking. Still asks before most commands.' },
  { value: 'auto', label: 'Auto', about: 'Works without asking. A safety check looks at each action and blocks risky ones, so it may still ask now and then.' },
  { value: 'plan', label: 'Plan only', about: 'Looks around and proposes a plan without changing anything. Lasts for this conversation.' },
];
type Model = { value: string; resolvedModel?: string; displayName?: string; description?: string; supportedEffortLevels?: string[]; supportsAutoMode?: boolean };
export type ClaudeState = { models: Model[]; mode: string; model?: string; effort?: string };

// Claude Code answers control requests on the same stream as everything else it says.
export function claudeControls(child: ChildProcessWithoutNullStreams) {
  const waiting = new Map<string, { resolve(value: any): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const settle = (id: string) => { const request = waiting.get(id); if (request) { clearTimeout(request.timer); waiting.delete(id); } return request; };
  return {
    ask(request: object): Promise<any> {
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject, timer: setTimeout(() => settle(id)?.reject(new Error('Claude Code did not answer. Try again.')), 15_000) });
        child.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n');
      });
    },
    receive(event: any) {
      if (event.type !== 'control_response') return;
      const request = settle(event.response?.request_id);
      if (event.response?.subtype === 'success') request?.resolve(event.response.response); else request?.reject(new Error(event.response?.error || 'Claude Code refused that.'));
    },
    end() { for (const id of [...waiting.keys()]) settle(id)?.reject(new Error('Claude Code closed before it answered. Try again.')); },
  };
}

export const claudeFlags = (chosen: Chosen) => [...(chosen.permissions ? ['--permission-mode', chosen.permissions] : []),
  ...(chosen.model ? ['--model', chosen.model] : []), ...(chosen.effort ? ['--effort', chosen.effort] : [])];

const applied = (models: Model[], settings: any) => {
  const running = String(settings?.applied?.model ?? '').replace(/\[[^\]]*\]$/, '');
  return { model: models.find(model => model.value !== 'default' && (model.resolvedModel ?? model.value) === running)?.value, effort: settings?.applied?.effort ?? undefined };
};
export const readApplied = async (state: ClaudeState, ask: (request: object) => Promise<any>) => applied(state.models, await ask({ subtype: 'get_settings' }));

// Starts Claude Code only to ask what it offers here. No message is sent, no hook or MCP server runs, and nothing is saved.
export async function readClaude(executable: string, cwd: string, chosen: Chosen, signal: AbortSignal): Promise<ClaudeState> {
  const child = spawn(executable, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio',
    '--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}', ...claudeFlags(chosen)], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const controls = claudeControls(child), stop = () => { controls.end(); child.kill(); };
  child.on('error', controls.end); child.on('close', controls.end); child.stdin.on('error', () => {}); child.stderr.resume();
  createInterface({ input: child.stdout }).on('line', line => { try { controls.receive(JSON.parse(line)); } catch {} });
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (signal.aborted) throw new Error('Closed');
    const [about, settings] = await Promise.all([controls.ask({ subtype: 'initialize' }), controls.ask({ subtype: 'get_settings' })]);
    const models: Model[] = Array.isArray(about?.models) ? about.models.filter((model: any) => typeof model?.value === 'string') : [];
    return { models, mode: about?.current_permission_mode ?? 'default', ...applied(models, settings) };
  } finally { signal.removeEventListener('abort', stop); stop(); }
}

export function claudeSettings(state: ClaudeState): Setting[] {
  const model = state.models.find(model => model.value === state.model);
  return [
    ...setting('permissions', state.mode, claudePermissions.filter(option => option.value !== 'auto' || !model || model.supportsAutoMode)),
    ...setting('model', state.model, state.models.filter(model => model.value !== 'default').map(model => ({ value: model.value, label: model.displayName || model.value, about: model.description }))),
    ...setting('effort', state.effort, (model?.supportedEffortLevels ?? []).map(value => ({ value, label: depth(value) }))),
  ];
}
