import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function cli(...args: string[]) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { timeout: 20_000,
      env: { ...process.env, REMOTE_CODE_CONFIG: join(tmpdir(), 'remote-code-missing', 'device.json') } },
    (error, stdout, stderr) => resolve({ code: Number((error as { code?: number } | null)?.code ?? 0), stdout, stderr }));
  });
}

for (const args of [[], ['--help']]) {
  test(`CLI shows usage for ${args[0] ?? 'no arguments'}`, async () => {
    const result = await cli(...args);
    assert.equal(result.code, 0);
    for (const command of ['pair --server', 'setup', 'panes', 'windows', 'share --window', 'share --pane', 'share --all-ai-workspaces']) assert.ok(result.stdout.includes(command));
  });
}
for (const [label, args, message] of [
  ['an unknown command', ['unknown'], /remote-code pair/], ['sharing without a target', ['share'], /share --pane/],
  ['pairing without a server', ['pair'], /pair --server/], ['an unknown option', ['share', '--panes', '%0'], /Unknown option/],
  ['a missing option value', ['pair', '--server'], /server/], ['mixed AI workspace scope', ['share', '--all-ai-workspaces', '--ai-workspace'], /Choose all AI workspaces/], ['a workspace without all-project mode', ['share', '--workspace', '/project'], /for --all-ai-workspaces/], ['two targets', ['share', '--pane', '%0', '--window', 'window:1:0'], /Choose one/],
  ['keeping a terminal unlocked', ['share', '--pane', '%0', '--keep-unlocked'], /is for shared windows/], ['an insecure server', ['pair', '--server', 'http://relay.example'], /Use HTTPS/], ['an inexact pane', ['share', '--pane', 'main'], /exact pane ID/],
] as [string, string[], RegExp][]) {
  test(`CLI rejects ${label} with a readable message and a failing exit code`, async () => {
    const result = await cli(...args);
    assert.equal(result.code, 1);
    assert.match(result.stdout + result.stderr, message);
    assert.doesNotMatch(result.stderr, /\n\s+at /, 'Stack traces are not user guidance');
  });
}

test('CLI lists windows as JSON for other programs', { skip: process.platform !== 'linux' && 'Uses the Linux portal adapter' }, async () => {
  const before = process.env.WAYLAND_DISPLAY; process.env.WAYLAND_DISPLAY = 'wayland-test';
  try {
    const result = await cli('windows', '--json');
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout).map((window: { id: string }) => window.id), ['portal:window']);
  } finally { if (before === undefined) delete process.env.WAYLAND_DISPLAY; else process.env.WAYLAND_DISPLAY = before; }
});
