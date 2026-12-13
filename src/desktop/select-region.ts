import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WindowFrame } from './worker.js';
import type { Region } from './region.js';

export async function selectRegion(frame: WindowFrame): Promise<Region> {
  const require = createRequire(import.meta.url);
  const profile = await mkdtemp(join(tmpdir(), 'remote-code-panel-'));
  try {
    const preview = join(profile, 'preview.json');
    await writeFile(preview, JSON.stringify(frame), { mode: 0o600 });
    return await new Promise<Region>((resolve, reject) => {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(require('electron'), [fileURLToPath(new URL('../../scripts/panel-window.cjs', import.meta.url)), profile, preview], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      let error = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { error = (error + chunk).slice(-1000); });
      child.stdin.on('error', () => {});
      child.once('error', reject);
      child.once('close', code => {
        try {
          const line = output.split('\n').find(line => line.startsWith('REMOTE_CODE_REGION:'));
          if (!line) throw new Error(code === 0 ? 'Panel sharing cancelled.' : 'The panel selector could not open. ' + error);
          resolve(JSON.parse(line.slice('REMOTE_CODE_REGION:'.length)));
        } catch (failure) { reject(failure); }
      });
      child.stdin.end();
    });
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
