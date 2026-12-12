import { setTimeout } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { loadConfig, serverUrl } from './config.js';
import { capturePane, selectPane, sendInput, sendKey } from './tmux.js';
import { sourceName, type SharedSource, type SourceInput, type SourceMessage } from './source.js';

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

export async function shareSource(source: SharedSource) {
  const config = await loadConfig();
  const url = serverUrl(config.server).replace(/^http/, 'ws') + '/v1/connect';
  const stop = new AbortController();
  // Identifies this process so reconnecting never disconnects other shared sessions.
  const instance = randomUUID();
  const shutdown = () => stop.abort();
  let latest: SourceMessage | undefined;
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  console.log(`Sharing ${source.info.name} (${source.info.interactive ? 'remote input enabled' : 'view only'}). Ctrl+C stops sharing.`);
  try {
    while (!stop.signal.aborted) {
      const socket = new WebSocket(url);
      const send = (value: object) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
      };
      let timer: ReturnType<typeof setInterval> | undefined;
      let reading = false;
      let writing = false;
      let revoked: string | undefined;
      let ready = false;
      const closeOnStop = () => socket.close();
      stop.signal.addEventListener('abort', closeOnStop, { once: true });
      socket.addEventListener('open', () => send({ type: 'auth', role: 'agent', token: config.token, instance }));
      socket.addEventListener('error', () => socket.close());
      socket.addEventListener('message', async event => {
        try {
          const message = JSON.parse(String(event.data));
          if (message.type === 'ready') {
            if (ready) { socket.close(); return; }
            ready = true;
            console.log('Connected to relay.');
            send({ type: 'sources', sources: [source.info] });
            if (latest) send(latest);
            timer = setInterval(async () => {
              if (reading) return;
              reading = true;
              try {
                const frame = await source.capture();
                if (frame) latest = frame;
                if (frame && socket.bufferedAmount < 256_000) send(frame);
              } catch (error) {
                send({ type: 'sources', sources: [] });
                console.error(`Sharing stopped. ${(error as Error).message}`);
                stop.abort();
              } finally { reading = false; }
            }, 1000);
          } else if (['input', 'key', 'pointer', 'scroll', 'drag'].includes(message.type)) {
            if (!ready || stop.signal.aborted || !source.info.interactive || message.sourceId !== source.info.id || writing) {
              send({ type: 'result', requestId: message.requestId, ok: false, error: 'Source is busy or view only' });
              return;
            }
            writing = true;
            try {
              await source.input(message as SourceInput);
              send({ type: 'result', requestId: message.requestId, ok: true });
            } catch (error) {
              send({ type: 'result', requestId: message.requestId, ok: false, error: String((error as Error).message ?? error).slice(0, 200) });
            } finally { writing = false; }
          }
        } catch { socket.close(); }
      });
      await new Promise<void>(resolve => socket.addEventListener('close', event => {
        if (event.code === 1008) revoked = event.reason || 'device revoked';
        resolve();
      }, { once: true }));
      clearInterval(timer);
      stop.signal.removeEventListener('abort', closeOnStop);
      if (revoked) throw new Error(`Connection rejected or device revoked (${revoked}). Pair again if needed.`);
      if (!stop.signal.aborted) {
        console.log('Disconnected. Reconnecting in five seconds.');
        await setTimeout(5000, undefined, { signal: stop.signal }).catch(() => {});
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
