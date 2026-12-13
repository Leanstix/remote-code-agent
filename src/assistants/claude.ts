import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { open, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { shareSource } from '../share.js';
import { sourceName, type SharedSource } from '../source.js';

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
  let active = false;
  let output = '';
  let previous = '';
  let partial = '';
  let failure = '';
  const approvals = new Map<string, any>();
  async function history() {
    const text = await readTranscript(join(projectDirectory(cwd), sessionId + '.jsonl'));
    const sections: string[] = [];
    for (const line of text.split('\n')) {
      try {
        const entry = JSON.parse(line);
        if (['user', 'assistant'].includes(entry.type) && !entry.isMeta) {
          const value = contentText(entry.message?.content);
          if (value) sections.push((entry.type === 'user' ? 'You' : 'Claude Code') + '\n' + value);
        }
      } catch {}
    }
    output = sections.join('\n\n').slice(-60_000);
  }
  await history();
  const source: SharedSource = {
    info: { id: sourceId, name: sourceName('Claude Code · ' + cwd.split(/[\\/]/).pop()), kind: 'chat', interactive: true, provider: 'claude', sessionId },
    async capture() {
      const text = ['Claude Code', 'Session ' + sessionId, active ? 'Working…' : 'Ready for a follow-up', output, partial, failure,
        ...[...approvals].map(([id, p]) => 'Approval ' + id + '\n' + p.tool_name + '\n' + JSON.stringify(p.input) + '\n/approve ' + id + ' or /decline ' + id),
        'Commands /new · /stop'].filter(Boolean).join('\n\n').slice(-65_536);
      if (text === previous) return;
      previous = text;
      return { type: 'screen', sourceId, text };
    },
    async input(message) {
      if (message.type === 'key' && (message.key === 'C-c' || message.key === 'Escape')) {
        child?.stdin.write(JSON.stringify({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } }) + '\n'); return;
      }
      if (message.type !== 'input' || !message.enter) throw new Error('Use Send to submit a complete follow-up.');
      const text = message.text?.trim();
      if (!text) return;
      if (text === '/stop') { child?.stdin.write(JSON.stringify({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } }) + '\n'); return; }
      if (text === '/new') { if (active) throw new Error('Stop the running response before starting a new session.'); child?.kill(); child = undefined; sessionId = randomUUID(); source.info.sessionId = sessionId; output = partial = failure = ''; approvals.clear(); return; }
      const decision = /^\/(approve|decline) (\S+)$/.exec(text);
      if (decision) {
        const request = approvals.get(decision[2]);
        if (!request || !child) throw new Error('That request is no longer pending.');
        child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: decision[2],
          response: decision[1] === 'approve' ? { behavior: 'allow', updatedInput: request.input } : { behavior: 'deny', message: 'Declined remotely' } } }) + '\n');
        approvals.delete(decision[2]); return;
      }
      if (active) throw new Error('Claude Code is working. Wait for its response or send /stop.');
      if (!child) {
        const executable = await claudeExecutable();
        const exists = (await listClaudeSessions(cwd)).some(session => session.id === sessionId);
        child = spawn(executable, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
          '--permission-prompt-tool', 'stdio', ...(exists ? ['--resume', sessionId] : ['--session-id', sessionId])], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
        const current = child;
        current.stdin.on('error', () => {});
        current.on('error', error => { failure = error.message; active = false; child = undefined; });
        current.stderr.on('data', chunk => { failure = (failure + String(chunk)).slice(-1500); });
        current.on('close', () => { if (child === current) { active = false; child = undefined; } });
        createInterface({ input: current.stdout }).on('line', line => {
          try {
            const event = JSON.parse(line);
            if (event.type === 'control_request' && event.request?.subtype === 'can_use_tool') approvals.set(event.request_id, event.request);
            if (event.type === 'assistant') { const text = contentText(event.message?.content); if (text) output = (output + '\n\nClaude Code\n' + text).slice(-60_000); partial = ''; }
            if (event.type === 'user' && Array.isArray(event.message?.content)) {
              const text = contentText(event.message.content.filter((part: any) => part.type === 'tool_result'));
              if (text) output = (output + '\n\nTool result\n' + text).slice(-60_000);
            }
            if (event.type === 'stream_event' && event.event?.delta?.type === 'text_delta') partial = (partial + event.event.delta.text).slice(-20_000);
            if (event.type === 'result') { active = false; partial = ''; approvals.clear(); if (event.is_error) failure = event.result || event.errors?.join('\n') || 'Claude Code turn failed.'; }
          } catch {}
        });
        await new Promise<void>((resolve, reject) => { current.once('spawn', resolve); current.once('error', reject); });
      }
      active = true; partial = failure = '';
      output = (output + '\n\nYou\n' + text).slice(-60_000);
      child.stdin.write(JSON.stringify({ type: 'user', session_id: sessionId, message: { role: 'user', content: text }, parent_tool_use_id: null }) + '\n');
    },
    async close() { child?.stdin.end(); child?.kill(); },
  };
  return source;
}

export async function shareClaude(selected: string, cwd = process.cwd()) {
  const source = await claudeSource(selected, cwd);
  try { await shareSource(source); } finally { await source.close(); }
}
