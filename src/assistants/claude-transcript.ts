import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize } from 'node:path';

export const claudeDirectory = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
export const projectDirectory = (cwd: string) => join(claudeDirectory(), 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
export const transcriptPath = (cwd: string, sessionId: string) => join(projectDirectory(cwd), sessionId + '.jsonl');

export function contentText(content: any): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => part.type === 'text' ? part.text : part.type === 'tool_use' ? 'Tool ' + part.name + '\n' + JSON.stringify(part.input) : part.type === 'tool_result' ? contentText(part.content) : '').filter(Boolean).join('\n');
}

// Long conversations reach tens of megabytes, so only one end of the file is ever read.
export async function readTranscript(path: string, max = 2_000_000, from: 'start' | 'end' = 'end') {
  const file = await open(path, 'r').catch(() => undefined);
  if (!file) return '';
  try {
    const size = (await file.stat()).size;
    const offset = from === 'end' ? Math.max(0, size - max) : 0;
    const buffer = Buffer.alloc(Math.min(size, max));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    return offset ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { await file.close(); }
}

// Changes whenever something is written to the file. Undefined while there is none.
export async function transcriptStamp(path: string) {
  const found = await stat(path).catch(() => undefined);
  return found && { stamp: found.size + ':' + found.mtimeMs, updated: found.mtimeMs };
}

const short = (value: string) => value.trim().split('\n')[0].slice(0, 100);

// The name Claude Code shows for a conversation. It writes the name again as the conversation grows.
export function titleIn(text: string) {
  let given = '', made = '';
  for (const line of text.split('\n')) {
    if (!line.includes('-title"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') given = short(entry.customTitle);
      if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') made = short(entry.aiTitle);
    } catch {}
  }
  return given || made;
}

// What its owner typed first. Tool results are also stored as messages from the user, and editors add context of their own.
function firstPrompt(text: string) {
  for (const line of text.split('\n')) {
    try {
      const entry = JSON.parse(line);
      if (entry.type !== 'user' || entry.isMeta || entry.isSidechain) continue;
      const content = entry.message?.content;
      const parts: unknown[] = typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter(part => part.type === 'text').map(part => part.text) : [];
      const typed = parts.find(part => typeof part === 'string' && part.trim() && !/^\s*<(ide_|command-|local-command|system-reminder|task-notification)/.test(part));
      if (typed) return short(typed as string);
    } catch {}
  }
  return '';
}

const part = 512 * 1024;
export async function transcriptTitle(path: string) {
  const ending = titleIn(await readTranscript(path, part));
  if (ending) return ending;
  const beginning = await readTranscript(path, part, 'start');
  return titleIn(beginning) || firstPrompt(beginning);
}

// Claude's directory names are lossy (for example /work/a-b and /work/a/b).
// Read the recorded project path instead of trying to decode the directory name.
export async function transcriptProject(path: string): Promise<string | undefined> {
  for (const line of (await readTranscript(path, part, 'start')).split('\n')) {
    try {
      const entry = JSON.parse(line);
      if (!entry.isSidechain && ['user', 'assistant'].includes(entry.type) && typeof entry.cwd === 'string' && isAbsolute(entry.cwd)) return normalize(entry.cwd);
    } catch {}
  }
}
