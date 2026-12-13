// One line of a conversation. Clients that know `messages` lay these out; others show the plain text.
export type Entry = { who: 'you' | 'assistant' | 'step'; text: string; detail?: string };
export type Question = { id: string; question: string; options: string[]; many?: boolean };
// Something the assistant cannot continue without.
export type Waiting = { id: string; kind: 'approval' | 'question'; title: string; detail?: string; questions?: Question[] };

const cut = (value: string, max: number) => value.length > max ? value.slice(0, max - 1) + '…' : value;

// Keeps the newest entries within what the relay accepts.
export function recent(entries: Entry[], room = 60_000) {
  const kept: Entry[] = [];
  for (const entry of [...entries].reverse()) {
    const value: Entry = { who: entry.who, text: cut(entry.text, 20_000), ...(entry.detail ? { detail: cut(entry.detail, 8_000) } : {}) };
    room -= value.text.length + (value.detail?.length ?? 0);
    if (room < 0 || kept.length === 400) break;
    kept.unshift(value);
  }
  return kept;
}

export const approval = (id: string, title: string, detail?: string): Waiting =>
  ({ id, kind: 'approval', title: cut(title, 200), ...(detail ? { detail: cut(detail, 2_000) } : {}) });

// Questions too long for the relay stay answerable through the conversation's own text.
export function question(id: string, questions: Question[]): Waiting | undefined {
  const fits = questions.length > 0 && questions.length <= 6 && questions.every(item => item.id && item.id.length <= 500
    && item.question && item.question.length <= 500 && item.options.length <= 8 && item.options.every(option => option && option.length <= 200));
  return fits ? { id, kind: 'question', title: cut(questions[0].question, 200), questions } : undefined;
}

export const listed = (waiting: (Waiting | undefined)[]) =>
  waiting.filter((item): item is Waiting => !!item && /^\S{1,100}$/.test(item.id)).slice(0, 5);

// What an assistant's tool call looks like to someone who is away from the computer.
export function toolStep(name: string, input: any): { title: string; ask: string; detail?: string } {
  const detail = typeof input?.command === 'string' ? input.command : input?.file_path ?? input?.notebook_path ?? input?.pattern ?? input?.url ?? input?.query;
  const known: Record<string, [string, string]> = { Bash: ['Ran a command', 'Run this command?'], Edit: ['Edited a file', 'Change this file?'],
    MultiEdit: ['Edited a file', 'Change this file?'], Write: ['Wrote a file', 'Write this file?'], Read: ['Read a file', 'Read this file?'],
    Grep: ['Searched the project', 'Search the project?'], Glob: ['Looked for files', 'Look for these files?'],
    WebFetch: ['Opened a web page', 'Open this web page?'], WebSearch: ['Searched the web', 'Search the web?'] };
  const [title, ask] = known[name] ?? [`Used ${name}`, `Allow ${name}?`];
  return { title, ask, detail: typeof detail === 'string' ? detail : input && Object.keys(input).length ? JSON.stringify(input) : undefined };
}
