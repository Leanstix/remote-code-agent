import { hostname } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { saveConfig, serverUrl } from './config.js';

class TemporaryPairingError extends Error {}
export const workstationName = (value = hostname()) => value.trim().slice(0, 80) || 'Workstation';

export async function pair(server: string, chosen?: string, interval = 5000) {
  server = serverUrl(server);
  async function post(path: string, body: object) {
    let response: Response;
    try {
      response = await fetch(server + path, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000) });
    } catch (cause) {
      throw new TemporaryPairingError(`Could not reach ${server}. Check the address and your connection.`, { cause });
    }
    const result = await response.json().catch(() => undefined) as any;
    if (response.ok && result) return result;
    const message = result?.message ?? `The server returned an unexpected response (${response.status}).`;
    if (response.ok || response.status === 429 || response.status >= 500) throw new TemporaryPairingError(message);
    throw new Error(message);
  }
  const name = workstationName(chosen?.trim() || undefined);
  const request = await post('/v1/pairings', { name });
  console.log(`Sign in on the Remote Code website and approve workstation ${name}.`);
  console.log(`Pairing code: ${request.code}`);
  console.log('This code expires in ten minutes. Press Ctrl+C to cancel.');
  // Measure locally: the workstation and server clocks may disagree.
  const deadline = performance.now() + 10 * 60 * 1000;
  let interrupted = false;
  while (performance.now() < deadline) {
    await setTimeout(interval);
    let result: any;
    try { result = await post('/v1/pairings/status', { pairingToken: request.pairingToken }); }
    catch (error) {
      // Losing this code after the owner approved it would leave an unusable workstation behind.
      if (!(error instanceof TemporaryPairingError)) throw error;
      if (!interrupted) console.error(`${error.message} Still waiting for approval.`);
      interrupted = true;
      continue;
    }
    interrupted = false;
    if (result.status === 'approved') {
      await saveConfig({ server, token: request.pairingToken, device: result.device });
      console.log(`Paired ${result.device.name}. Select a source to begin sharing.`);
      return;
    }
  }
  throw new Error('Pairing expired. Run the command again.');
}
