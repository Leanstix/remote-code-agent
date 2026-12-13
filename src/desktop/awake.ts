import { createInterface } from 'node:readline';

// Handles the one request capture helpers accept: keeping the workstation from locking itself.
export function answerKeepUnlocked(apply: (on: boolean) => void, input: NodeJS.ReadableStream, emit: (message: object) => void) {
  createInterface({ input }).on('line', line => {
    const { requestId, keepUnlocked } = JSON.parse(line);
    if (typeof keepUnlocked !== 'boolean') return;
    try { apply(keepUnlocked); emit({ type: 'result', requestId, ok: true }); }
    catch (error) { emit({ type: 'result', requestId, ok: false, error: (error as Error).message.slice(0, 200) }); }
  });
}
