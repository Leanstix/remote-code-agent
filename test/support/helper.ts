import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jpeg from 'jpeg-js';

// Substitutes the Wayland helper program, so the real process protocol is exercised
// without opening a window picker or sending input to the desktop running the tests.
export async function fakeHelper(body: string, extra: Record<string, string> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-helper-'));
  const program = join(directory, 'helper');
  const image = jpeg.encode({ width: 800, height: 600, data: Buffer.alloc(800 * 600 * 4, 255) }, 30).data.toString('base64');
  await writeFile(program, `#!${process.execPath}
const emit = message => process.stdout.write('REMOTE_CODE:' + JSON.stringify(message) + '\\n');
const frame = (frameId, extra = {}) => emit({ type: 'frame', frameId, width: 800, height: 600, geometryVersion: 1, jpeg: '${image}', ...extra });
const onInput = handler => require('node:readline').createInterface({ input: process.stdin }).on('line', line => handler(JSON.parse(line)));
process.stdin.on('end', () => process.exit(0));
process.stdin.resume(); // Like the real helper, stay running until the agent closes stdin.
${body}
`);
  await chmod(program, 0o755);
  const changes: Record<string, string> = { REMOTE_CODE_PYTHON: program, WAYLAND_DISPLAY: 'wayland-test', ...extra };
  const previous = Object.fromEntries(Object.keys(changes).map(key => [key, process.env[key]]));
  Object.assign(process.env, changes);
  return { directory, async close() {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await rm(directory, { recursive: true, force: true });
  } };
}
