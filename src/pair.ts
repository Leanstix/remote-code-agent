import { hostname } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { saveConfig, serverUrl } from './config.js';

export async function pair(server: string) {
  server = serverUrl(server);
  async function post(path: string, body: object) {
    const response = await fetch(server + path, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000) });
    const result = await response.json() as any;
    if (!response.ok) throw new Error(result.message ?? 'Pairing failed');
    return result;
  }
  const request = await post('/v1/pairings', { name: hostname() });
  console.log(`Sign in on the Remote Code website and approve workstation ${hostname()}.`);
  console.log(`Pairing code: ${request.code}`);
  console.log('This code expires in ten minutes. Press Ctrl+C to cancel.');
  while (Date.now() < request.expiresAt) {
    await setTimeout(5000);
    const result = await post('/v1/pairings/status', { pairingToken: request.pairingToken });
    if (result.status === 'approved') {
      await saveConfig({ server, token: request.pairingToken, device: result.device });
      console.log(`Paired ${result.device.name}. Select a source to begin sharing.`);
      return;
    }
  }
  throw new Error('Pairing expired. Run the command again.');
}
