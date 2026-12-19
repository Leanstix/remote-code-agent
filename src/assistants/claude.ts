import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { shareSource } from '../share.js';
import { sourceName, type SharedSource } from '../source.js';
import { claudeControls, claudeFlags, claudePermissions, claudeSettings, readApplied, readClaude, type ClaudeState } from './claude-settings.js';
import { latestFirst } from './sessions.js';
import { remember, remembered, settingCommand, type Chosen, type SettingId } from './settings.js';
import { ClaudeLink } from './claude-link.js';
import { claudeProcesses, liveClaude, ownClaude, type LiveClaude } from './claude-live.js';
import { claudeDirectory, contentText, projectDirectory, readTranscript, transcriptPath, transcriptStamp, transcriptTitle, transcriptProject } from './claude-transcript.js';
import { answersTo, approval, listed, question, recent, toolStep, type Asked, type Entry } from './conversation.js';

export async function claudeExecutable() {
  if (process.env.REMOTE_CODE_CLAUDE) return process.env.REMOTE_CODE_CLAUDE;
  const extensions = join(homedir(), '.vscode/extensions');
  const installed = (await readdir(extensions).catch(() => [])).filter(name => name.startsWith('anthropic.claude-code-')).sort().reverse();
  if (installed[0]) return join(extensions, installed[0], 'resources/native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return 'claude';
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
const titles = new Map<string, { stamp: string; title: string }>();
async function savedClaude(cwd: string, id: string, open?: LiveClaude) {
  const path = transcriptPath(cwd, id), found = await transcriptStamp(path);
  if (!found && !open) return;
  let known = titles.get(path);
  if (found && known?.stamp !== found.stamp) titles.set(path, known = { stamp: found.stamp, title: await transcriptTitle(path) });
  return { id, name: known?.title || 'Claude Code conversation', cwd, updated: found?.updated,
    ...(open ? { status: open.status, openIn: open.openIn } : {}) };
}
export async function listClaudeSessions(cwd = process.cwd()) {
  const files = (await readdir(projectDirectory(cwd)).catch(() => [])).filter(name => /^[a-f0-9-]+\.jsonl$/.test(name));
  const live = await liveClaude(cwd), sessions = [];
  for (const file of files) {
    const id = file.slice(0, -6);
    const recorded = await transcriptProject(transcriptPath(cwd, id));
    if (recorded && recorded !== cwd) continue;
    const session = await savedClaude(cwd, id, live.get(id));
    if (session) sessions.push(session);
  }
  return sessions.sort(latestFirst);
}

// Discover real paths from Claude's own records. Never guess the project from the
// encoded folder name, or a similarly named project could receive the wrong chat.
export async function listAllClaudeSessions() {
  const projects = join(claudeDirectory(), 'projects');
  const live = await claudeProcesses(), sessions = [];
  const seen = new Set<string>(), ambiguous = new Set<string>();
  for (const directory of await readdir(projects, { withFileTypes: true }).catch(() => [])) {
    if (!directory.isDirectory()) continue;
    const root = join(projects, directory.name);
    for (const file of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!file.isFile() || !/^[a-f0-9-]+\.jsonl$/.test(file.name)) continue;
      const id = file.name.slice(0, -6), path = join(root, file.name);
      const cwd = await transcriptProject(path);
      if (!cwd || projectDirectory(cwd) !== root) { ambiguous.add(path); continue; }
      const key = JSON.stringify([cwd, id]);
      const session = await savedClaude(cwd, id, live.get(key));
      if (session) { sessions.push(session); seen.add(key); }
    }
  }
  // A running Claude can register before its first transcript is written.
  for (const [key, open] of live) {
    if (seen.has(key) || !/^[a-f0-9-]+$/.test(open.sessionId)) continue;
    const path = transcriptPath(open.cwd, open.sessionId);
    const recorded = await transcriptProject(path);
    if (ambiguous.has(path) || (recorded && recorded !== open.cwd)) continue;
    const session = await savedClaude(open.cwd, open.sessionId, open);
    if (session) sessions.push(session);
  }
  return sessions.sort(latestFirst);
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
  // Set while another Claude Code on this computer, such as the one in VS Code, has this conversation open.
  let elsewhere: LiveClaude | undefined;
  // The way into that one, when VS Code started it through our wrapper.
  let link: ClaudeLink | undefined;
  const pending = () => !child && link ? link.waiting : approvals;
  const waiting = () => listed([...pending()].map(([id, request]) => {
    if (asking(request)) return question(id, asked(request));
    const step = toolStep(request.tool_name, request.input);
    return approval(id, step.ask, [step.detail, request.input?.description].filter(Boolean).join('\n'));
  }));
  const closed = new AbortController();
  let seen: string | undefined;
  // Messages on their way to VS Code's Claude Code. It writes them down once it gets to them.
  const sent = new Map<string, { text: string; at: number }>();
  async function history() {
    const reading = sessionId, path = transcriptPath(cwd, reading), found = await transcriptStamp(path);
    if (!found || found.stamp === seen) return;
    const text = await readTranscript(path), named = await transcriptTitle(path);
    // What our own Claude Code says arrives while it says it, so the file is not needed once that runs.
    if (child || sessionId !== reading) return;
    seen = found.stamp;
    const sections: string[] = [];
    entries = []; partial = '';
    for (const line of text.split('\n')) {
      try {
        const entry = JSON.parse(line);
        sent.delete(entry.uuid);
        // A message Claude Code took in while it worked.
        if (entry.type === 'attachment' && entry.attachment?.type === 'queued_command' && entry.attachment.commandMode === 'prompt') {
          sent.delete(entry.attachment.source_uuid);
          const value = contentText(entry.attachment.prompt);
          if (value) { entries.push({ who: 'you', text: value }); sections.push('You\n' + value); }
        }
        if (['user', 'assistant'].includes(entry.type) && !entry.isMeta) {
          const value = contentText(entry.message?.content);
          entries.push(...entriesFrom(entry.type, entry.message?.content));
          if (value) sections.push((entry.type === 'user' ? 'You' : 'Claude Code') + '\n' + value);
        }
      } catch {}
    }
    output = sections.join('\n\n').slice(-60_000);
    title = named || title;
    entries = recent(entries);
  }
  // Another Claude Code writes to the same transcript, so reading it again shows what happens there.
  // A reply and the next look at the screen can need this at the same moment. They share one.
  let following: Promise<void> | undefined;
  const follow = () => following ??= catchUp().finally(() => { following = undefined; });
  async function catchUp() {
    elsewhere = (await liveClaude(cwd)).get(sessionId);
    if (elsewhere && child && !active) { child.kill(); child = undefined; }
    if (link && (link.closed || link.path !== elsewhere?.socket)) { link.close(); link = undefined; sent.clear(); }
    if (!link && elsewhere?.socket) link = await ClaudeLink.open(elsewhere.socket).catch(() => undefined);
    if (closed.signal.aborted) link?.close();
    if (!child) await history();
    // Commands for Claude Code itself are not always written down.
    if (elsewhere?.status !== 'working') for (const [id, { at }] of sent) if (Date.now() - at > 10_000) sent.delete(id);
  }
  await follow();
  // A plan is for one conversation, so it is never the way the next one starts.
  let chosen = await remembered('claude', cwd, claudePermissions.map(option => option.value).filter(value => value !== 'plan'));
  let state: ClaudeState | undefined;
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
  async function stop() {
    if (!child && link) { await link.stop(); sent.clear(); return; }
    if (!child && elsewhere) throw new Error(`This runs in ${elsewhere.openIn}. Stop it there.`);
    child?.stdin.write(JSON.stringify({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } }) + '\n');
  }
  const source: SharedSource = {
    info: { id: sourceId, name: sourceName('Claude Code · ' + cwd.split(/[\\/]/).pop()), kind: 'chat', interactive: true, provider: 'claude', sessionId },
    async capture() {
      await follow();
      const working = active || elsewhere?.status === 'working';
      source.info.status = working ? 'working' : 'ready';
      // The apps only let their user watch while this is set.
      source.info.openIn = link && !child ? undefined : elsewhere?.openIn;
      source.info.waiting = waiting();
      source.info.settings = state && !elsewhere ? claudeSettings(state) : undefined;
      // Until something is asked, the project's name is the only thing to call it.
      title ||= entries.find(entry => entry.who === 'you')?.text.trim().split('\n')[0].slice(0, 100) ?? '';
      if (title) source.info.name = sourceName('Claude Code · ' + title);
      const text = ['Claude Code', 'Session ' + sessionId, elsewhere ? (working ? 'Working in ' : 'Open in ') + elsewhere.openIn : working ? 'Working…' : 'Ready for a follow-up', output, ...[...sent.values()].map(({ text }) => 'You\n' + text), partial, failure,
        ...[...pending()].map(([id, p]) => asking(p) ? 'Question ' + id + '\n' + JSON.stringify(p.input.questions) + '\nReply /answer ' + id + ' {"question":["answer"]}'
          : 'Approval ' + id + '\n' + p.tool_name + '\n' + JSON.stringify(p.input) + '\n/approve ' + id + ' or /decline ' + id),
        'Commands /new · /stop'].filter(Boolean).join('\n\n').slice(-65_536);
      if (text === previous) return;
      previous = text;
      return { type: 'screen', sourceId, text, messages: recent([...entries, ...[...sent.values()].map(({ text }) => ({ who: 'you' as const, text })), ...(partial ? [{ who: 'assistant' as const, text: partial }] : []),
        ...(failure ? [{ who: 'step' as const, text: 'Problem', detail: failure }] : [])]) };
    },
    async input(message) {
      if (message.type === 'key' && (message.key === 'C-c' || message.key === 'Escape')) {
        await stop(); return;
      }
      if (message.type !== 'input' || !message.enter) throw new Error('Use Send to submit a complete follow-up.');
      const text = message.text?.trim();
      if (!text) return;
      if (text === '/stop') { await stop(); return; }
      if (text === '/new') { if (active) throw new Error('Stop the running response before starting a new session.'); child?.kill(); child = undefined; sessionId = randomUUID(); seen = elsewhere = undefined; link?.close(); link = undefined; sent.clear(); source.info.sessionId = sessionId; output = partial = failure = ''; entries = []; title = ''; source.info.name = sourceName('Claude Code · ' + cwd.split(/[\\/]/).pop()); approvals.clear(); return; }
      const decision = /^\/(approve|decline|answer) (\S+)(?: ([\s\S]+))?$/.exec(text);
      // Two of them writing to one conversation would work against each other, so the one in VS Code gets the reply.
      if (!decision) {
        await follow();
        if (elsewhere && link && !child) {
          if (settingCommand(text)) throw new Error(`Change that in ${elsewhere.openIn} while this conversation is open there.`);
          const id = randomUUID();
          sent.set(id, { text, at: Date.now() });
          try { await link.send(text, id); } catch (error) { sent.delete(id); throw error; }
          return;
        }
        if (elsewhere) throw new Error(`This conversation is open in ${elsewhere.openIn}. Close it there to reply from here.`);
      }
      const setting = settingCommand(text);
      if (setting) { await change(setting.id, setting.value); return; }
      if (decision) {
        const request = pending().get(decision[2]);
        if (!request || !child && !link) throw new Error('That request is no longer pending.');
        if (decision[1] === 'answer') {
          if (!asking(request)) throw new Error('This is an approval request.');
          const answers = Object.fromEntries(answersTo(asked(request), decision[3]).map(item => [item.id, item.answers.join(', ')]));
          request.input = { ...request.input, answers };
        }
        const response = decision[1] !== 'decline' ? { behavior: 'allow', updatedInput: request.input } : { behavior: 'deny', message: 'Declined remotely' };
        if (!child) { await link!.decide(decision[2], response); return; }
        child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: decision[2], response } }) + '\n');
        approvals.delete(decision[2]); return;
      }
      if (!child) {
        const executable = await claudeExecutable();
        const exists = (await listClaudeSessions(cwd)).some(session => session.id === sessionId);
        child = spawn(executable, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
          '--permission-prompt-tool', 'stdio', ...claudeFlags(chosen), ...(exists ? ['--resume', sessionId] : ['--session-id', sessionId])], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
        const current = child, currentControls = controls = claudeControls(current);
        current.stdin.on('error', () => {});
        ownClaude.add(current.pid);
        current.on('error', error => { failure = error.message; active = false; child = undefined; });
        current.stderr.on('data', chunk => { failure = (failure + String(chunk)).slice(-1500); });
        current.on('close', () => { ownClaude.remove(current.pid); currentControls.end(); if (child === current) { active = false; child = undefined; } });
        createInterface({ input: current.stdout }).on('line', line => {
          // It was stopped, so what it still had to say no longer counts.
          if (child !== current) return;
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
    async close() { closed.abort(); link?.close(); child?.stdin.end(); child?.kill(); },
  };
  return source;
}

export async function shareClaude(selected: string, cwd = process.cwd()) {
  const source = await claudeSource(selected, cwd);
  try { await shareSource(source); } finally { await source.close(); }
}
