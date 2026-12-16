import { setTimeout } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { localDictation, type Dictation } from './dictation/dictation.js';
import { loadConfig, serverUrl } from './config.js';
import { capturePane, selectPane, sendInput, sendKey } from './tmux.js';
import { sourceName, TemporaryCaptureError, type SharedSource, type SourceCollection, type SourceInput, type SourceMessage } from './source.js';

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
// `patience` is how long a busy workstation may fail to show a source before it is withdrawn.
export type ShareTiming = { handshake: number; heartbeat: number; reconnect: number; closing: number; patience: number };
const defaultTiming: ShareTiming = { handshake: 20_000, heartbeat: 15_000, reconnect: 5000, closing: 2000, patience: 30_000 };

export async function shareSource(source: SharedSource, options: Partial<ShareTiming> = {}) {
  return shareSources({ sources: () => [source], close: () => source.close() }, options);
}

// Keeps this computer listed as online. Nothing on it can be seen or used until something is shared.
export async function stayOnline(options: Partial<ShareTiming> = {}) {
  console.log('This computer shows as online in Remote Code. Nothing is shared. Ctrl+C goes offline.');
  await shareSources({ sources: () => [], async close() {} }, options);
}

export async function shareSources(collection: SourceCollection, options: Partial<ShareTiming> = {}, dictation: Dictation = localDictation()) {
  const timing = { ...defaultTiming, ...options };
  const config = await loadConfig();
  const url = serverUrl(config.server).replace(/^http/, 'ws') + '/v1/connect';
  const stop = new AbortController();
  // Identifies this process so reconnecting never disconnects other shared sessions.
  const instance = randomUUID();
  const shutdown = () => stop.abort();
  const latest = new Map<string, SourceMessage>();
  const unsent = new Set<string>();
  const missed = new Map<string, { at: number; lost: number }>();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  for (const source of collection.sources()) {
    if (source.info.keepUnlocked) console.log(unlockedNotice);
    console.log(`Sharing ${source.info.name} (${source.info.interactive ? 'remote input enabled' : 'view only'}). Ctrl+C stops sharing.`);
  }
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
      const writing = new Set<string>();
      let published = '';
      const publish = () => {
        const sources = collection.sources().map(({ info }) => info.kind === 'chat' && info.interactive && !info.aiWorkspace && dictation.progress() !== undefined ? { ...info, dictation: dictation.progress() } : info);
        const snapshot = JSON.stringify(sources);
        if (snapshot !== published) { send({ type: 'sources', sources }); published = snapshot; }
        for (const id of latest.keys()) if (!sources.some(source => source.id === id)) { latest.delete(id); unsent.delete(id); }
      };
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
            publish();
            for (const frame of latest.values()) send(frame);
            unsent.clear();
            update = async () => {
              if (reading || finished || stop.signal.aborted) return;
              reading = true;
              try { for (const source of collection.sources()) { try {
                const frame = await source.capture();
                missed.delete(source.info.id);
                if (frame) { latest.set(source.info.id, frame); unsent.add(source.info.id); }
                publish();
                // Terminals report only changes, so a screen skipped on a slow link must be sent later.
                if (unsent.has(source.info.id) && !finished && socket.bufferedAmount < 256_000) { send(latest.get(source.info.id)!); unsent.delete(source.info.id); }
              } catch (error) {
                // A busy workstation must not end sharing while its owner is away.
                const before = missed.get(source.info.id), at = performance.now();
                // A long gap between two attempts is sleep or a lost connection, not a failing source.
                const lost = before ? before.lost + Math.min(at - before.at, 10_000) : 0;
                missed.set(source.info.id, { at, lost });
                if (error instanceof TemporaryCaptureError && lost < timing.patience) {
                  if (!before) console.error(`Capture delayed. ${error.message}`);
                  continue;
                }
                if (collection.remove) { await collection.remove(source.info.id); publish(); console.error(`Session closed. ${(error as Error).message}`); continue; }
                send({ type: 'sources', sources: [] });
                console.error(`Sharing stopped. ${(error as Error).message}`);
                stop.abort();
              } } } finally { reading = false; }
            };
            // Window frames already come from an independent capture worker. Relay the latest
            // picture promptly, while staying below the relay's 100 updates per 10 seconds.
            timer = setInterval(update, collection.sources().some(source => source.info.kind === 'window') ? 150 : 1000);
            void update();
          } else if (message.type === 'prepareDictation' || message.type === 'dictate') {
            // Speaking a message never keeps the conversation itself busy.
            try {
              const source = collection.sources().find(source => source.info.id === message.sourceId);
              if (!ready || stop.signal.aborted || source?.info.kind !== 'chat' || !source.info.interactive) throw new Error('This conversation does not take dictation.');
              let text: string | undefined;
              if (message.type === 'prepareDictation') { await dictation.prepare(); publish(); }
              else text = await dictation.hear({ id: String(message.dictationId), audio: Buffer.from(String(message.audio), 'base64'), last: message.last === true, language: message.language });
              send({ type: 'result', requestId: message.requestId, ok: true, ...(text === undefined ? {} : { text: text.slice(0, 8000) }) });
            } catch (error) { send({ type: 'result', requestId: message.requestId, ok: false, error: String((error as Error).message ?? error).slice(0, 200) }); }
          } else if (['input', 'key', 'pointer', 'scroll', 'drag', 'keepUnlocked'].includes(message.type)) {
            const source = collection.sources().find(source => source.info.id === message.sourceId);
            if (!ready || stop.signal.aborted || !source?.info.interactive || writing.has(source.info.id)) {
              send({ type: 'result', requestId: message.requestId, ok: false, error: 'Source is busy or view only' });
              return;
            }
            writing.add(source.info.id);
            try {
              let result: void | { openedSourceId: string } = undefined;
              if (message.type === 'keepUnlocked') {
                if (!source.keepUnlocked || typeof message.on !== 'boolean') throw new Error('This source cannot keep the computer unlocked');
                await source.keepUnlocked(message.on);
                source.info.keepUnlocked = message.on;
                publish();
                console.log(message.on ? unlockedNotice : 'The computer can lock itself again.');
              } else result = await source.input(message as SourceInput);
              publish();
              send({ type: 'result', requestId: message.requestId, ok: true, ...result });
            } catch (error) {
              send({ type: 'result', requestId: message.requestId, ok: false, error: String((error as Error).message ?? error).slice(0, 200) });
            } finally { writing.delete(source.info.id); }
            if (source.info.kind !== 'window') {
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
    dictation.close();
    try { await collection.close(); }
    finally {
      process.removeListener('SIGINT', shutdown);
      process.removeListener('SIGTERM', shutdown);
    }
  }
}
