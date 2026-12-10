import { setTimeout } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { loadConfig, serverUrl } from './config.js';
import { capturePane, selectPane, sendInput, sendKey } from './tmux.js';

export async function share(paneId: string, interactive: boolean) {
  const config = await loadConfig();
  const pane = await selectPane(paneId);
  const sourceId = randomUUID();
  const url = serverUrl(config.server).replace(/^http/, 'ws') + '/v1/connect';
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  console.log(`Sharing ${pane.session} ${pane.id} (${interactive ? 'remote input enabled' : 'view only'}). Ctrl+C stops sharing.`);
  try {
    while (!stop.signal.aborted) {
      const socket = new WebSocket(url);
      const send = (value: object) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
      };
      let timer: ReturnType<typeof setInterval> | undefined;
      let reading = false;
      let writing = false;
      let previous = '';
      let revoked = false;
      const closeOnStop = () => socket.close();
      stop.signal.addEventListener('abort', closeOnStop, { once: true });
      socket.addEventListener('open', () => send({ type: 'auth', role: 'agent', token: config.token }));
      socket.addEventListener('error', () => socket.close());
      socket.addEventListener('message', async event => {
        try {
          const message = JSON.parse(String(event.data));
          if (message.type === 'ready') {
            console.log('Connected to relay.');
            send({ type: 'sources', sources: [{ id: sourceId, name: `${pane.session}: ${pane.title}`,
              kind: 'terminal', interactive }] });
            timer = setInterval(async () => {
              if (reading) return;
              reading = true;
              try {
                const text = await capturePane(pane);
                if (text !== previous) { send({ type: 'screen', sourceId, text }); previous = text; }
              } catch {
                send({ type: 'sources', sources: [] });
                console.error('The selected pane closed. Sharing stopped.');
                stop.abort();
              } finally { reading = false; }
            }, 1000);
          } else if (message.type === 'input' || message.type === 'key') {
            if (!interactive || message.sourceId !== sourceId || writing) {
              send({ type: 'result', requestId: message.requestId, ok: false, error: 'Source is busy or view only' });
              return;
            }
            writing = true;
            try {
              if (message.type === 'key') await sendKey(pane, message.key);
              else await sendInput(pane, message.text, message.enter);
              send({ type: 'result', requestId: message.requestId, ok: true });
            } catch (error) {
              send({ type: 'result', requestId: message.requestId, ok: false, error: (error as Error).message });
            } finally { writing = false; }
          }
        } catch { socket.close(); }
      });
      await new Promise<void>(resolve => socket.addEventListener('close', event => {
        revoked = event.code === 1008;
        resolve();
      }, { once: true }));
      clearInterval(timer);
      stop.signal.removeEventListener('abort', closeOnStop);
      if (revoked) throw new Error('Connection rejected or device revoked. Pair again if needed.');
      if (!stop.signal.aborted) {
        console.log('Disconnected. Reconnecting in five seconds.');
        await setTimeout(5000, undefined, { signal: stop.signal }).catch(() => {});
      }
    }
  } finally {
    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);
  }
}
