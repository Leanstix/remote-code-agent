// One line of a conversation. Clients that know `messages` lay these out; others show the plain text.
export type Entry = { who: 'you' | 'assistant' | 'step'; text: string; detail?: string };
// `question` and `options` are short enough for every relay. `full` is the whole question when that was not,
// and `about` says more about each option, in the same order.
export type Question = { id: string; question: string; options: string[]; many?: boolean; full?: string; about?: { text?: string; preview?: string }[] };
// A question as the assistant asked it.
export type Asked = { id: string; question: string; options: { label: string; description?: string; preview?: string }[]; many?: boolean };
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

const shorten = (value: string, max: number) => {
  const note = '… (shortened, the rest is on the computer)';
  return value.length <= max ? value : max > note.length ? value.slice(0, max - note.length) + note : '';
};
const shownId = (asked: Asked, index: number) => asked.id.length <= 500 ? asked.id : `question-${index + 1}`;
const shownLabels = (asked: Asked) => asked.options.filter(option => option.label).slice(0, 8)
  .map((option, index) => option.label.length <= 200 ? option.label : `${cut(option.label, 190)} (${index + 1})`);

// Anything too long for the relay is shortened and says so, rather than leaving the question out.
export function question(id: string, asked: Asked[]): Waiting | undefined {
  if (!asked.length || asked.length > 6 || asked.some(item => !item.id || !item.question)) return;
  let room = 20_000;
  const take = (value: string | undefined, max: number) => { const text = value ? shorten(value, Math.min(max, room)) : ''; room -= text.length; return text || undefined; };
  const questions = asked.map((item, index): Question => {
    const options = item.options.filter(option => option.label), shown = options.slice(0, 8), rest = options.slice(8).map(option => option.label);
    const whole = rest.length ? `${item.question}\n\nMore choices, which you can write as your own answer: ${rest.join(', ')}` : item.question;
    const full = whole.length > 500 ? take(whole, 4_000) : undefined;
    const about = shown.map(option => {
      const text = take([option.label.length > 200 && option.label, option.description].filter(Boolean).join('\n'), 1_000);
      const preview = take(option.preview?.replace(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/, '$1'), 4_000);
      return { ...(text ? { text } : {}), ...(preview ? { preview } : {}) };
    });
    return { id: shownId(item, index), question: shorten(whole, 500), options: shownLabels(item), ...(item.many ? { many: true } : {}),
      ...(full ? { full } : {}), ...(about.some(one => one.text || one.preview) ? { about } : {}) };
  });
  return { id, kind: 'question', title: cut(asked[0].question, 200), questions };
}

// Reads `/answer` and puts back the IDs and option names the assistant used. Throws when a question has no answer.
export function answersTo(asked: Asked[], reply: string | undefined) {
  const values = JSON.parse(reply ?? '{}');
  return asked.map((item, index) => {
    const given = values[shownId(item, index)] ?? values[item.id];
    if (!Array.isArray(given) || !given.length || !given.every((value: unknown) => typeof value === 'string')) throw new Error('Provide an answer for ' + cut(item.question, 120));
    const labels = shownLabels(item), options = item.options.filter(option => option.label);
    return { id: item.id, answers: given.map((value: string) => options[labels.indexOf(value)]?.label ?? value) };
  });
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
