import { setTimeout } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { loadConfig, serverUrl } from './config.js';
import { capturePane, selectPane, sendInput, sendKey } from './tmux.js';
import { sourceName, TemporaryCaptureError, type SharedSource, type SourceInput, type SourceMessage } from './source.js';

export async function share(paneId: string, interactive: boolean) {
  const pane = await selectPane(paneId);
  const sourceId = randomUUID();
  let previous = '';
  await shareSource({
    info: { id: sourceId, name: sourceName(`${pane.session}: ${pane.title}`), kind: 'terminal', interactive },
    async capture() {
      const text = await capturePane(pane);
      if (text === previous) return;
      previous = text;
      return { type: 'screen', sourceId, text };
    },
    async input(message) {
      if (message.type === 'key') await sendKey(pane, message.key!, message.modifiers);
      else if (message.type === 'input') await sendInput(pane, message.text!, message.enter!);
      else throw new Error('This source accepts terminal input');
    },
    async close() {},
  });
}

const unlockedNotice = 'The computer stays unlocked while this window is shared. Anyone at it can use it.';

// `handshake` bounds connection setup. `heartbeat` is the ping interval; silence for
// a whole interval means the link is dead even when the socket still looks open.
export type ShareTiming = { handshake: number; heartbeat: number; reconnect: number; closing: number };
const defaultTiming: ShareTiming = { handshake: 20_000, heartbeat: 15_000, reconnect: 5000, closing: 2000 };

export async function shareSource(source: SharedSource, options: Partial<ShareTiming> = {}) {
  const timing = { ...defaultTiming, ...options };
  const config = await loadConfig();
  const url = serverUrl(config.server).replace(/^http/, 'ws') + '/v1/connect';
  const stop = new AbortController();
  // Identifies this process so reconnecting never disconnects other shared sessions.
  const instance = randomUUID();
  const shutdown = () => stop.abort();
  let latest: SourceMessage | undefined;
  let unsent = false;
  let missed = 0;
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  if (source.info.keepUnlocked) console.log(unlockedNotice);
  console.log(`Sharing ${source.info.name} (${source.info.interactive ? 'remote input enabled' : 'view only'}). Ctrl+C stops sharing.`);
  try {
    while (!stop.signal.aborted) {
      const socket = new WebSocket(url);
      const send = (value: object) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
      };
      let timer: ReturnType<typeof setInterval> | undefined;
      let update: (() => Promise<void>) | undefined;
      const soon: ReturnType<typeof globalThis.setTimeout>[] = [];
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let awaitingPong = false;
      let reading = false;
      let writing = false;
      let revoked: string | undefined;
      let ready = false;
      let closed!: () => void;
      let finished = false;
      const ended = new Promise<void>(resolve => { closed = () => { finished = true; resolve(); }; });
      // A dead link never completes the close handshake, so do not wait for one.
      const abandon = () => { closed(); socket.close(); };
      const handshake = globalThis.setTimeout(abandon, timing.handshake);
      let closing: ReturnType<typeof globalThis.setTimeout> | undefined;
      const closeOnStop = () => { socket.close(); closing = globalThis.setTimeout(closed, timing.closing); };
      stop.signal.addEventListener('abort', closeOnStop, { once: true });
      socket.addEventListener('open', () => send({ type: 'auth', role: 'agent', token: config.token, instance }));
      socket.addEventListener('error', () => socket.close());
      socket.addEventListener('message', async event => {
        // A dead link can revive after it was replaced. Its commands were already reported as unknown.
        if (finished) return;
        awaitingPong = false;
        try {
          const message = JSON.parse(String(event.data));
          if (message.type === 'ready') {
            if (ready) { socket.close(); return; }
            ready = true;
            clearTimeout(handshake);
            if (message.heartbeat === true) {
              heartbeat = setInterval(() => {
                if (awaitingPong) { abandon(); return; }
                awaitingPong = true;
                send({ type: 'ping' });
              }, timing.heartbeat);
            }
            console.log('Connected to relay.');
            send({ type: 'sources', sources: [source.info] });
            if (latest) send(latest);
            unsent = false;
            update = async () => {
              if (reading || finished || stop.signal.aborted) return;
              reading = true;
              try {
                const frame = await source.capture();
                missed = 0;
                if (frame) { latest = frame; unsent = true; }
                // Terminals report only changes, so a screen skipped on a slow link must be sent later.
                if (unsent && !finished && socket.bufferedAmount < 256_000) { send(latest!); unsent = false; }
              } catch (error) {
                // A busy workstation must not end sharing while its owner is away.
                if (error instanceof TemporaryCaptureError && ++missed < 30) {
                  if (missed === 1) console.error(`Capture delayed. ${error.message}`);
                  return;
                }
                send({ type: 'sources', sources: [] });
                console.error(`Sharing stopped. ${(error as Error).message}`);
                stop.abort();
              } finally { reading = false; }
            };
            // Window frames already come from an independent capture worker. Relay the latest
            // picture promptly, while staying below the relay's 100 updates per 10 seconds.
            timer = setInterval(update, source.info.kind === 'window' ? 150 : 1000);
            if (source.info.kind === 'window') void update();
          } else if (['input', 'key', 'pointer', 'scroll', 'drag', 'keepUnlocked'].includes(message.type)) {
            if (!ready || stop.signal.aborted || !source.info.interactive || message.sourceId !== source.info.id || writing) {
              send({ type: 'result', requestId: message.requestId, ok: false, error: 'Source is busy or view only' });
              return;
            }
            writing = true;
            try {
              if (message.type === 'keepUnlocked') {
                if (!source.keepUnlocked || typeof message.on !== 'boolean') throw new Error('This source cannot keep the computer unlocked');
                await source.keepUnlocked(message.on);
                source.info.keepUnlocked = message.on;
                send({ type: 'sources', sources: [source.info] });
                console.log(message.on ? unlockedNotice : 'The computer can lock itself again.');
              } else await source.input(message as SourceInput);
              send({ type: 'result', requestId: message.requestId, ok: true });
            } catch (error) {
              send({ type: 'result', requestId: message.requestId, ok: false, error: String((error as Error).message ?? error).slice(0, 200) });
            } finally { writing = false; }
            if (source.info.kind === 'terminal') {
              // Show what the input did without waiting for the next terminal poll.
              for (const timer of soon.splice(0)) clearTimeout(timer);
              for (const delay of [150, 450]) soon.push(globalThis.setTimeout(() => void update?.(), delay));
            }
          }
        } catch { socket.close(); }
      });
      socket.addEventListener('close', event => {
        if (event.code === 1008) revoked = event.reason || 'device revoked';
        closed();
      }, { once: true });
      await ended;
      clearInterval(timer);
      for (const timer of soon) clearTimeout(timer);
      clearInterval(heartbeat);
      clearTimeout(handshake);
      clearTimeout(closing);
      stop.signal.removeEventListener('abort', closeOnStop);
      if (revoked) throw new Error(`Connection rejected or device revoked (${revoked}). Pair again if needed.`);
      if (!stop.signal.aborted) {
        console.log(`Disconnected. Reconnecting in ${timing.reconnect / 1000} seconds.`);
        await setTimeout(timing.reconnect, undefined, { signal: stop.signal }).catch(() => {});
      }
    }
  } finally {
    try { await source.close(); }
    finally {
      process.removeListener('SIGINT', shutdown);
      process.removeListener('SIGTERM', shutdown);
    }
  }
}
