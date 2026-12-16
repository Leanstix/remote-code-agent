import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeSource, listClaudeSessions } from '../src/assistants/claude.js';

const cwd = '/work/shop';
const id = (last: number) => `aaaaaaaa-0000-4000-8000-00000000000${last}`;
const line = (value: object) => JSON.stringify(value) + '\n';
const you = (content: unknown, more = {}) => line({ type: 'user', message: { content }, ...more });
const reply = (text: string) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
// More than any single read of the file covers.
const work = Array.from({ length: 250 }, (_, index) => you([{ type: 'tool_result', content: `output ${index} ` + 'x'.repeat(10_000) }])).join('');

async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'remote-code-transcript-')), directory = join(root, 'projects/-work-shop');
  await mkdir(directory, { recursive: true });
  const before = { config: process.env.CLAUDE_CONFIG_DIR, claude: process.env.REMOTE_CODE_CLAUDE };
  process.env.CLAUDE_CONFIG_DIR = root; process.env.REMOTE_CODE_CLAUDE = join(root, 'none');
  t.after(async () => {
    for (const [name, value] of [['CLAUDE_CONFIG_DIR', before.config], ['REMOTE_CODE_CLAUDE', before.claude]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(root, { recursive: true, force: true });
  });
  return { root, path: (last: number) => join(directory, id(last) + '.jsonl') };
}
const named = async (last: number) => (await listClaudeSessions(cwd)).find(session => session.id === id(last))?.name;

test('CLAUDE-TITLE a long conversation is called what Claude Code calls it, never a piece of tool output', async t => {
  const f = await project(t);
  await writeFile(f.path(1), you('Plan the week') + work + line({ type: 'ai-title', aiTitle: 'Weekly planning' }) + reply('Done'));
  assert.equal(await named(1), 'Weekly planning');
  await appendFile(f.path(1), line({ type: 'custom-title', customTitle: 'My plan' }) + line({ type: 'ai-title', aiTitle: 'Weekly planning' }));
  assert.equal(await named(1), 'My plan', 'a name its owner gave wins, and a changed file is read again');
  const source = await claudeSource(id(1), cwd); await source.capture();
  assert.equal(source.info.name, 'Claude Code · My plan'); await source.close();
});

test('CLAUDE-TITLE without a title, it is the first thing its owner typed', async t => {
  const f = await project(t);
  await writeFile(f.path(1), you('Hidden', { isMeta: true }) + you('From a helper', { isSidechain: true }) + you([{ type: 'text', text: '<ide_opened_file>The user opened a.ts</ide_opened_file>' }, { type: 'text', text: 'Fix the cart\nand the header' }]) + work);
  await writeFile(f.path(2), you([{ type: 'tool_result', content: 'never a name, even when it mentions "ai-title"' }]));
  await writeFile(f.path(3), '');
  assert.equal(await named(1), 'Fix the cart');
  assert.equal(await named(2), 'Claude Code conversation'); assert.equal(await named(3), 'Claude Code conversation');
});
