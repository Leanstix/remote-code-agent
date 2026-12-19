#!/usr/bin/env node
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { configPath, loadConfig } from './config.js';
import { setupClaudeIde, setupCodexIde } from './assistants/setup-ide.js';
import { shareAIWorkspace } from './assistants/workspace.js';
import { shareAllAIWorkspaces } from './assistants/workspaces.js';
import { listCodexSessions, shareCodex } from './assistants/codex.js';
import { listClaudeSessions, shareClaude } from './assistants/claude.js';
import { pair } from './pair.js';
import { listPanes, startPaneShare } from './tmux.js';
import { share, stayOnline } from './share.js';
import { listWindows, shareWindow } from './windows.js';
import { extensionId, setupGnome } from './gnome.js';

// Node gives an address a quarter of a second to answer, which many weak networks need longer for.
setDefaultAutoSelectFamilyAttemptTimeout(3000);
try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    server: { type: 'string' }, name: { type: 'string' }, help: { type: 'boolean' },
    pane: { type: 'string' }, interactive: { type: 'boolean', default: false },
    window: { type: 'string' }, 'keep-unlocked': { type: 'boolean', default: false }, json: { type: 'boolean', default: false },
    'ai-panel': { type: 'boolean' },
    'ai-workspace': { type: 'boolean' }, 'all-ai-workspaces': { type: 'boolean' }, workspace: { type: 'string', multiple: true },
    executable: { type: 'string' }, provider: { type: 'string' }, thread: { type: 'string' }, cwd: { type: 'string' },
  } });
  if (values['all-ai-workspaces'] && (values['ai-workspace'] || values.pane || values.window || values.provider || values.thread || values.cwd)) throw new Error('Choose all AI workspaces or one specific source; use --workspace to include an empty project.');
  if (values.workspace && !values['all-ai-workspaces']) throw new Error('--workspace is for --all-ai-workspaces.');
  if (values.pane && values.window) throw new Error('Choose one application window or one terminal pane');
  if (values['keep-unlocked'] && !values.window) throw new Error('--keep-unlocked is for shared windows. Terminals work while the computer is locked.');
  if (positionals[0] === 'pair' && values.server) await pair(values.server, values.name);
  else if (positionals[0] === 'codex-bridge' && values.executable) {
    const executable = await setupCodexIde(values.executable);
    console.log(values.json ? JSON.stringify({ executable }) : executable);
  }
  else if (positionals[0] === 'claude-bridge') {
    const executable = await setupClaudeIde();
    if (values.json) console.log(JSON.stringify({ executable }));
    else console.log(`To reply to Claude Code conversations that are open in VS Code, set claudeCode.claudeProcessWrapper in VS Code to\n${executable}\nand reload the VS Code window once.`);
  }
  else if (positionals[0] === 'share' && values['all-ai-workspaces']) await shareAllAIWorkspaces((values.workspace ?? []).map(path => resolve(path)));
  else if (positionals[0] === 'share' && values['ai-workspace']) await shareAIWorkspace(resolve(values.cwd ?? process.cwd()));
  else if (positionals[0] === 'setup') {
    console.log(`Installed the GNOME add-on ${extensionId} in ${await setupGnome()}`);
    console.log('Log out of your computer and back in once to start it. Shared windows then come to the front by themselves.');
  }
  else if (positionals[0] === 'sessions' || (positionals[0] === 'share' && values.provider)) {
    if (!['codex', 'claude'].includes(values.provider ?? '')) throw new Error('Choose --provider codex or --provider claude.');
    const cwd = resolve(values.cwd ?? process.cwd());
    if (positionals[0] === 'sessions') {
      const sessions = values.provider === 'codex' ? await listCodexSessions(cwd) : await listClaudeSessions(cwd);
      if (values.json) console.log(JSON.stringify(sessions)); else console.table(sessions);
    } else {
      if (!values.thread) throw new Error('Select --thread <session-id> from remote-code sessions, or --thread new.');
      if (values.provider === 'codex') await shareCodex(values.thread, cwd); else await shareClaude(values.thread, cwd);
    }
  }
  else if (positionals[0] === 'online') { await stayOnline(); process.exit(); }
  else if (positionals[0] === 'panes') console.table(await listPanes());
  else if (positionals[0] === 'windows') {
    const windows = await listWindows(values['ai-panel']);
    if (values.json) console.log(JSON.stringify(windows)); else console.table(windows);
  }
  else if (positionals[0] === 'share' && (values.window || values.pane)) {
    if (values.window) await shareWindow(values.window, values.interactive, values['keep-unlocked']);
    else if (values.pane && process.env.TMUX_PANE === values.pane) {
      await loadConfig();
      const window = await startPaneShare(values.pane, [
        process.execPath, ...process.execArgv, process.argv[1], 'share', '--pane', values.pane,
        ...(values.interactive ? ['--interactive'] : []),
      ], resolve(configPath()));
      console.log(`Sharing ${values.pane} in a separate tmux window. Run tmux select-window -t ${window} to view its status or stop sharing with Ctrl+C.`);
    } else await share(values.pane!, values.interactive);
    // A dead relay socket must not keep a stopped command running.
    process.exit();
  }
  else {
    console.log('remote-code pair --server https://your-server.example [--name "Office desk"]');
    console.log('remote-code online   (shows this computer as online without sharing anything)');
    console.log('remote-code setup   (GNOME on Wayland: lets shared windows come to the front)');
    console.log('remote-code sessions --provider codex [--json]');
    console.log('remote-code claude-bridge   (lets you reply to Claude Code conversations that are open in VS Code)');
    console.log('remote-code share --all-ai-workspaces [--workspace /path/to/project]');
    console.log('remote-code share --ai-workspace [--cwd /path/to/project]');
    console.log('remote-code share --provider codex --thread <session-id|new>');
    console.log('remote-code share --provider claude --thread <session-id|new>');
    console.log('remote-code panes   (terminals running in tmux; nothing else needs tmux)');
    console.log('remote-code windows');
    console.log('remote-code share --window window:123:0 [--interactive] [--keep-unlocked]');
    console.log('remote-code share --pane %0 [--interactive]');
    console.log('Choose any listed pane. Sharing from inside that same pane starts a separate tmux window for the relay.');
    if (positionals.length && !values.help) process.exitCode = 1;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
