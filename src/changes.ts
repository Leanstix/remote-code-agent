// What is new in a text, beside the parts it shares with the text before: either new characters, or where to copy from.
export type Step = string | [from: number, length: number];
const block = 32;

// A conversation grows at its end and is cut at its beginning, so whole stretches stay the same but move.
export function changes(before: string, after: string): Step[] {
  const known = new Map<string, number>(), steps: Step[] = [];
  for (let at = 0; at + block <= before.length; at += block) { const piece = before.slice(at, at + block); if (!known.has(piece)) known.set(piece, at); }
  let written = 0;
  for (let at = 0; at + block <= after.length;) {
    let from = known.get(after.slice(at, at + block));
    if (from === undefined) { at++; continue; }
    let start = at, end = at + block, to = from + block;
    while (start > written && from > 0 && after[start - 1] === before[from - 1]) { start--; from--; }
    while (end < after.length && to < before.length && after[end] === before[to]) { end++; to++; }
    if (start > written) steps.push(after.slice(written, start));
    steps.push([from, end - start]);
    at = written = end;
  }
  if (written < after.length) steps.push(after.slice(written));
  return steps;
}

export function apply(before: string | undefined, steps: Step[], longest = 1_100_000) {
  if (before === undefined) throw new Error('Nothing to change');
  let after = '';
  for (const step of steps) {
    if (typeof step !== 'string' && step[0] + step[1] > before.length) throw new Error('These changes belong to another text');
    after += typeof step === 'string' ? step : before.slice(step[0], step[0] + step[1]);
    if (after.length > longest) throw new Error('Too long');
  }
  return after;
}

// A short name for a text, for two sides to find out whether they have the same one.
export function mark(text: string) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let at = 0; at < text.length; at++) { const letter = text.charCodeAt(at); a = Math.imul(a ^ letter, 2654435761); b = Math.imul(b ^ letter, 1597334677); }
  a = Math.imul(a ^ a >>> 16, 2246822507) ^ Math.imul(b ^ b >>> 13, 3266489909); b = Math.imul(b ^ b >>> 16, 2246822507) ^ Math.imul(a ^ a >>> 13, 3266489909);
  return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0');
}

// The end of a long screen, which is what matters most. Sent first, it is there at once even on the worst connection,
// and the rest follows as changes: `firstRoom` letters more at first, then as many as the connection carries in good time.
export const firstRoom = 4000;
export const nextStep = (step: number, took: number) => took < 1000 ? Math.min(step * 4, 500_000) : took > 3000 ? Math.max(firstRoom / 4, step / 2) : step;
export function newest<T extends { text: string; messages?: { text: string; detail?: string }[]; sessions?: unknown[] }>(screen: T, room: number): T {
  if (room >= 1_000_000) return screen;
  const kept: { text: string; detail?: string }[] = []; let left = room;
  for (const entry of [...screen.messages ?? []].reverse()) {
    left -= entry.text.length + (entry.detail?.length ?? 0) + 40;
    if (left < 0 && kept.length) break;
    kept.unshift(left < 0 ? { ...entry, text: entry.text.slice(0, room), ...(entry.detail === undefined ? {} : { detail: '' }) } : entry);
    if (left < 0) break;
  }
  return { ...screen, text: screen.text.slice(-room), ...(screen.messages ? { messages: kept } : {}), ...(screen.sessions ? { sessions: screen.sessions.slice(0, Math.ceil(room / 200)) } : {}) };
}
