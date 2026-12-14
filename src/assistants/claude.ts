import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { open, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { shareSource } from '../share.js';
import { sourceName, type SharedSource } from '../source.js';
import { claudeControls, claudeFlags, claudePermissions, claudeSettings, readApplied, readClaude, type ClaudeState } from './claude-settings.js';
import { remember, remembered, settingCommand, type Chosen, type SettingId } from './settings.js';
import { answersTo, approval, listed, question, recent, toolStep, type Asked, type Entry } from './conversation.js';

export async function claudeExecutable() {
  if (process.env.REMOTE_CODE_CLAUDE) return process.env.REMOTE_CODE_CLAUDE;
  const extensions = join(homedir(), '.vscode/extensions');
  const installed = (await readdir(extensions).catch(() => [])).filter(name => name.startsWith('anthropic.claude-code-')).sort().reverse();
  if (installed[0]) return join(extensions, installed[0], 'resources/native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return 'claude';
}
const projectDirectory = (cwd: string) => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
function contentText(content: any): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => part.type === 'text' ? part.text : part.type === 'tool_use' ? 'Tool ' + part.name + '\n' + JSON.stringify(part.input) : part.type === 'tool_result' ? contentText(part.content) : '').filter(Boolean).join('\n');
}
// A transcript line can hold several things: words, tool calls, and the results of earlier calls.
function entriesFrom(type: string, content: any): Entry[] {
  const who = type === 'user' ? 'you' : 'assistant';
  if (typeof content === 'string') return content ? [{ who, text: content }] : [];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part): Entry[] => {
    if (part.type === 'text' && part.text) return [{ who, text: part.text }];
    if (part.type === 'tool_use') { const step = toolStep(part.name, part.input); return [{ who: 'step', text: step.title, detail: step.detail }]; }
    if (part.type === 'tool_result') { const text = contentText(part.content); return text ? [{ who: 'step', text: 'Result', detail: text }] : []; }
    return [];
  });
}
async function readTranscript(path: string) {
  const file = await open(path, 'r').catch(() => undefined);
  if (!file) return '';
  try {
    const size = (await file.stat()).size;
    const offset = Math.max(0, size - 2_000_000);
    const buffer = Buffer.alloc(Math.min(size, 2_000_000));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    return offset ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { await file.close(); }
}
export async function listClaudeSessions(cwd = process.cwd()) {
  const directory = projectDirectory(cwd);
  const files = (await readdir(directory).catch(() => [])).filter(name => /^[a-f0-9-]+\.jsonl$/.test(name));
  const sessions = [];
  for (const file of files) {
    const entries = (await readTranscript(join(directory, file))).split('\n');
    let title = '';
    for (const line of entries) {
      try { const entry = JSON.parse(line); if (entry.type === 'user' && !entry.isMeta) { title = contentText(entry.message?.content).slice(0, 100); if (title) break; } } catch {}
    }
    sessions.push({ id: file.slice(0, -6), name: title || 'Claude Code conversation', cwd });
  }
  return sessions;
}
export async function claudeSource(selected: string, cwd = process.cwd()): Promise<SharedSource> {
  if (selected !== 'new' && !/^[a-f0-9-]+$/.test(selected)) throw new Error('Choose a Claude session from remote-code sessions.');
  const sourceId = randomUUID();
  let sessionId = selected === 'new' ? randomUUID() : selected;
  let child: ChildProcessWithoutNullStreams | undefined;
  let controls: ReturnType<typeof claudeControls> | undefined;
  let active = false;
  let output = '';
  let previous = '';
  let partial = '';
  let failure = '';
  const approvals = new Map<string, any>();
  let entries: Entry[] = [];
  let title = '';
  const asking = (request: any) => request.tool_name === 'AskUserQuestion' && Array.isArray(request.input?.questions);
  const asked = (request: any): Asked[] => request.input.questions.map((item: any) => ({ id: item.question, question: item.question, options: item.options ?? [], many: !!item.multiSelect }));
  const waiting = () => listed([...approvals].map(([id, request]) => {
    if (asking(request)) return question(id, asked(request));
    const step = toolStep(request.tool_name, request.input);
    return approval(id, step.ask, [step.detail, request.input?.description].filter(Boolean).join('\n'));
  }));
  async function history() {
    const text = await readTranscript(join(projectDirectory(cwd), sessionId + '.jsonl'));
    const sections: string[] = [];
    entries = [];
    for (const line of text.split('\n')) {
      try {
        const entry = JSON.parse(line);
        if (['user', 'assistant'].includes(entry.type) && !entry.isMeta) {
          const value = contentText(entry.message?.content);
          entries.push(...entriesFrom(entry.type, entry.message?.content));
          if (value) sections.push((entry.type === 'user' ? 'You' : 'Claude Code') + '\n' + value);
        }
      } catch {}
    }
    output = sections.join('\n\n').slice(-60_000);
    title = entries.find(entry => entry.who === 'you')?.text.trim().split('\n')[0].slice(0, 100) ?? '';
    entries = recent(entries);
  }
  await history();
  // A plan is for one conversation, so it is never the way the next one starts.
  let chosen = await remembered('claude', cwd, claudePermissions.map(option => option.value).filter(value => value !== 'plan'));
  let state: ClaudeState | undefined;
  const closed = new AbortController();
  const look = async (wanted = chosen) => readClaude(await claudeExecutable(), cwd, wanted, closed.signal);
  // Until Claude Code has answered, and with versions that cannot, the apps simply offer no settings.
  void look().then(found => { state ??= found; }, () => {});
  async function change(id: SettingId, value: string) {
    if (!state || !claudeSettings(state).some(item => item.id === id && item.options.some(option => option.value === value))) throw new Error('Claude Code does not offer that here.');
    const changes: Chosen = { [id]: value };
    // Some models cannot work in Auto. Asking first is the safe way to go on.
    if (id === 'model' && state.mode === 'auto' && !state.models.find(model => model.value === value)?.supportsAutoMode) changes.permissions = 'default';
    const next = { ...chosen, ...changes };
    if (child && controls) {
      const { ask } = controls;
      if (next.permissions && next.permissions !== state.mode) await ask({ subtype: 'set_permission_mode', mode: next.permissions });
      if (id === 'model') await ask({ subtype: 'set_model', model: value });
      if (id === 'effort') await ask({ subtype: 'apply_flag_settings', settings: { effortLevel: value } });
      state = { ...state, mode: next.permissions ?? state.mode, ...await readApplied(state, ask) };
    } else state = await look(next);
    chosen = next;
    if (changes.permissions !== 'plan') await remember('claude', cwd, changes);
  }
  const source: SharedSource = {
    info: { id: sourceId, name: sourceName('Claude Code · ' + cwd.split(/[\\/]/).pop()), kind: 'chat', interactive: true, provider: 'claude', sessionId },
    async capture() {
      source.info.status = active ? 'working' : 'ready';
      source.info.waiting = waiting();
      if (state) source.info.settings = claudeSettings(state);
      // Until something is asked, the project's name is the only thing to call it.
      title ||= entries.find(entry => entry.who === 'you')?.text.trim().split('\n')[0].slice(0, 100) ?? '';
      if (title) source.info.name = sourceName('Claude Code · ' + title);
      const text = ['Claude Code', 'Session ' + sessionId, active ? 'Working…' : 'Ready for a follow-up', output, partial, failure,
        ...[...approvals].map(([id, p]) => asking(p) ? 'Question ' + id + '\n' + JSON.stringify(p.input.questions) + '\nReply /answer ' + id + ' {"question":["answer"]}'
          : 'Approval ' + id + '\n' + p.tool_name + '\n' + JSON.stringify(p.input) + '\n/approve ' + id + ' or /decline ' + id),
        'Commands /new · /stop'].filter(Boolean).join('\n\n').slice(-65_536);
      if (text === previous) return;
      previous = text;
      return { type: 'screen', sourceId, text, messages: recent([...entries, ...(partial ? [{ who: 'assistant' as const, text: partial }] : []),
        ...(failure ? [{ who: 'step' as const, text: 'Problem', detail: failure }] : [])]) };
    },
    async input(message) {
      if (message.type === 'key' && (message.key === 'C-c' || message.key === 'Escape')) {
        child?.stdin.write(JSON.stringify({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } }) + '\n'); return;
      }
      if (message.type !== 'input' || !message.enter) throw new Error('Use Send to submit a complete follow-up.');
      const text = message.text?.trim();
      if (!text) return;
      if (text === '/stop') { child?.stdin.write(JSON.stringify({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } }) + '\n'); return; }
      if (text === '/new') { if (active) throw new Error('Stop the running response before starting a new session.'); child?.kill(); child = undefined; sessionId = randomUUID(); source.info.sessionId = sessionId; output = partial = failure = ''; entries = []; title = ''; source.info.name = sourceName('Claude Code · ' + cwd.split(/[\\/]/).pop()); approvals.clear(); return; }
      const setting = settingCommand(text);
      if (setting) { await change(setting.id, setting.value); return; }
      const decision = /^\/(approve|decline|answer) (\S+)(?: ([\s\S]+))?$/.exec(text);
      if (decision) {
        const request = approvals.get(decision[2]);
        if (!request || !child) throw new Error('That request is no longer pending.');
        if (decision[1] === 'answer') {
          if (!asking(request)) throw new Error('This is an approval request.');
          const answers = Object.fromEntries(answersTo(asked(request), decision[3]).map(item => [item.id, item.answers.join(', ')]));
          request.input = { ...request.input, answers };
        }
        child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: decision[2],
          response: decision[1] !== 'decline' ? { behavior: 'allow', updatedInput: request.input } : { behavior: 'deny', message: 'Declined remotely' } } }) + '\n');
        approvals.delete(decision[2]); return;
      }
      if (!child) {
        const executable = await claudeExecutable();
        const exists = (await listClaudeSessions(cwd)).some(session => session.id === sessionId);
        child = spawn(executable, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
          '--permission-prompt-tool', 'stdio', ...claudeFlags(chosen), ...(exists ? ['--resume', sessionId] : ['--session-id', sessionId])], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
        const current = child, currentControls = controls = claudeControls(current);
        current.stdin.on('error', () => {});
        current.on('error', error => { failure = error.message; active = false; child = undefined; });
        current.stderr.on('data', chunk => { failure = (failure + String(chunk)).slice(-1500); });
        current.on('close', () => { currentControls.end(); if (child === current) { active = false; child = undefined; } });
        createInterface({ input: current.stdout }).on('line', line => {
          try {
            const event = JSON.parse(line);
            currentControls.receive(event);
            // Approving a plan, for one, changes what it may do from then on.
            if (event.type === 'system' && claudePermissions.some(option => option.value === event.permissionMode)) {
              chosen = { ...chosen, permissions: event.permissionMode };
              if (state) state = { ...state, mode: event.permissionMode };
            }
            // A message sent while it worked may start a turn of its own after the first one ends.
            if (event.type === 'system' && event.subtype === 'init' || event.type === 'assistant' || event.type === 'stream_event') active = true;
            if (event.type === 'control_request' && event.request?.subtype === 'can_use_tool') approvals.set(event.request_id, event.request);
            if (event.type === 'assistant') { const text = contentText(event.message?.content); if (text) output = (output + '\n\nClaude Code\n' + text).slice(-60_000); entries = recent([...entries, ...entriesFrom('assistant', event.message?.content)]); partial = ''; }
            if (event.type === 'user' && Array.isArray(event.message?.content)) {
              const text = contentText(event.message.content.filter((part: any) => part.type === 'tool_result'));
              if (text) output = (output + '\n\nTool result\n' + text).slice(-60_000);
              entries = recent([...entries, ...entriesFrom('user', event.message.content.filter((part: any) => part.type === 'tool_result'))]);
            }
            if (event.type === 'stream_event' && event.event?.delta?.type === 'text_delta') partial = (partial + event.event.delta.text).slice(-20_000);
            if (event.type === 'result') { active = false; partial = ''; approvals.clear(); if (event.is_error) failure = event.result || event.errors?.join('\n') || 'Claude Code turn failed.'; }
          } catch {}
        });
        await new Promise<void>((resolve, reject) => { current.once('spawn', resolve); current.once('error', reject); });
      }
      // Claude Code reads what arrives while it works at its next step, so the words it is still writing stay.
      if (!active) partial = '';
      active = true; failure = '';
      output = (output + '\n\nYou\n' + text).slice(-60_000);
      entries = recent([...entries, { who: 'you', text }]);
      child.stdin.write(JSON.stringify({ type: 'user', session_id: sessionId, message: { role: 'user', content: text }, parent_tool_use_id: null }) + '\n');
    },
    async close() { closed.abort(); child?.stdin.end(); child?.kill(); },
  };
  return source;
}

export async function shareClaude(selected: string, cwd = process.cwd()) {
  const source = await claudeSource(selected, cwd);
  try { await shareSource(source); } finally { await source.close(); }
}
