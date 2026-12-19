import { randomUUID } from 'node:crypto';
import { isAbsolute, normalize } from 'node:path';
import { connectCodex, connectCodexSession } from './ide-servers.js';
import type { CodexConnection } from './rpc.js';
import { latestFirst, type SavedSession } from './sessions.js';
import { shareSource } from '../share.js';
import { sourceName, type SharedSource, type SourceInfo } from '../source.js';
import { codexOverrides, codexPermissions, codexSettings, type CodexState } from './codex-settings.js';
import { remember, remembered, settingCommand, type Chosen } from './settings.js';
import { answersTo, approval, listed, question, recent, type Asked, type Entry } from './conversation.js';

export async function listCodexSessions(cwd?: string, connect = connectCodex) {
  const rpc = await connect();
  try {
    const sessions: (SavedSession & { cwd: string })[] = [];
    const cursors = new Set<string>(), ids = new Set<string>();
    let cursor: string | undefined;
    do {
      const result = await rpc.call('thread/list', { limit: 100, sourceKinds: ['vscode', 'cli', 'appServer'], ...(cwd ? { cwd } : {}), ...(cursor ? { cursor } : {}) });
      for (const thread of result.data) {
        // Never trust a provider's directory filter to be an authorization boundary.
        if (typeof thread.cwd !== 'string' || !isAbsolute(thread.cwd) || (cwd && normalize(thread.cwd) !== normalize(cwd))) continue;
        if (typeof thread.id !== 'string' || ids.has(thread.id)) continue;
        ids.add(thread.id);
        sessions.push({ id: thread.id, name: thread.name || thread.preview?.slice(0, 100) || 'Codex conversation', cwd: normalize(thread.cwd),
          ...(typeof thread.updatedAt === 'number' ? { updated: thread.updatedAt * 1000 } : {}), ...(thread.status?.type === 'active' ? { status: 'working' } : {}) });
      }
      cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (cursor && cursors.has(cursor)) throw new Error('Codex returned a repeated conversation cursor.');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return sessions.sort(latestFirst);
  } finally { rpc.close(); }
}

export function codexSource(rpc: CodexConnection, selected: string, cwd: string, connect = connectCodexSession): SharedSource {
  const sourceId = randomUUID();
  const info: SourceInfo = { id: sourceId, name: sourceName('Codex · ' + cwd.split(/[\\/]/).pop()), kind: 'chat', interactive: true, provider: 'codex', ...(selected !== 'new' ? { sessionId: selected } : {}) };
  let threadId = selected;
  let previous = '';
  let draft = '';
  let activeTurn: string | undefined;
  let lastError = '';
  let resumed = false;
  // Chosen here but not yet used: Codex takes new settings with the message that starts its next turn.
  let chosen: Chosen = {};
  let state: CodexState = {};
  let models: any[] = [];
  const recalled = remembered('codex', cwd, codexPermissions.map(option => option.value)).then(saved => { chosen = saved; });
  let offered: Promise<void> | undefined;
  const report = (result: any) => { if (result?.model) state = { model: result.model, effort: result.reasoningEffort ?? undefined, approvalPolicy: result.approvalPolicy, approvalsReviewer: result.approvalsReviewer, sandboxPolicy: result.sandbox }; };
  const streaming = new Map<string, string>();
  const requests = new Map<string, { id: number | string; method: string; params: any }>();
  const receive: CodexConnection['onMessage'] = message => {
    const params = message.params;
    if (message.method === 'serverRequest/resolved') { requests.delete(String(params?.requestId)); return; }
    if (!params || params.threadId !== threadId) return;
    if (message.method === 'thread/settings/updated' && params.threadSettings) {
      const { model, effort, approvalPolicy, approvalsReviewer, sandboxPolicy } = params.threadSettings;
      state = { model, effort: effort ?? undefined, approvalPolicy, approvalsReviewer, sandboxPolicy };
    }
    if (message.method === 'turn/started') activeTurn = params.turn.id;
    if (message.method === 'turn/completed') {
      activeTurn = undefined;
      requests.clear();
      streaming.clear();
      if (params.turn.error) lastError = params.turn.error.message;
    }
    if (message.method === 'item/agentMessage/delta' || message.method === 'item/commandExecution/outputDelta') {
      streaming.set(params.itemId, ((streaming.get(params.itemId) ?? '') + params.delta).slice(-30_000));
    }
    if (message.method === 'item/completed') streaming.delete(params.item.id);
    if (message.method === 'error') lastError = params.error?.message || 'Codex reported a turn error.';
    if (message.id !== undefined && message.method) requests.set(String(message.id), { id: message.id, method: message.method, params });
  };
  rpc.onMessage = receive;
  async function thread() {
    if (threadId === 'new') {
      const result = await rpc.call('thread/start', { cwd });
      threadId = result.thread.id; resumed = true; report(result);
      info.sessionId = threadId;
    }
    const result = await rpc.call('thread/read', { threadId, includeTurns: true });
    return result.thread;
  }
  function itemText(item: any): string {
    if (item.type === 'userMessage') return 'You\n' + item.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('\n');
    if (item.type === 'agentMessage') return 'Codex\n' + item.text;
    if (item.type === 'commandExecution') return '$ ' + item.command + '\n' + (item.aggregatedOutput || item.status);
    if (item.type === 'fileChange') return 'File changes\n' + (item.changes ?? []).map((change: any) => change.path + '\n' + (change.diff ?? '')).join('\n');
    if (item.type === 'mcpToolCall') return 'Tool ' + item.server + '/' + item.tool + ' · ' + item.status;
    return '';
  }
  function itemEntries(item: any): Entry[] {
    if (item.type === 'userMessage') return [{ who: 'you', text: item.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('\n') }];
    if (item.type === 'agentMessage') return [{ who: 'assistant', text: item.text }];
    if (item.type === 'commandExecution') return [{ who: 'step', text: item.status === 'inProgress' ? 'Running a command' : 'Ran a command', detail: '$ ' + item.command + (item.aggregatedOutput ? '\n' + item.aggregatedOutput : '') }];
    if (item.type === 'fileChange') {
      const changes = item.changes ?? [];
      return [{ who: 'step', text: changes.length === 1 ? 'Edited ' + changes[0].path : `Edited ${changes.length} files`, detail: changes.map((change: any) => change.path + '\n' + (change.diff ?? '')).join('\n') }];
    }
    if (item.type === 'mcpToolCall') return [{ who: 'step', text: 'Used ' + item.server + '/' + item.tool }];
    return [];
  }
  const asked = (params: any): Asked[] => (params.questions ?? []).map((item: any) => ({ id: item.id, question: item.question || item.header || item.id,
    options: (item.options ?? []).map((option: any) => typeof option === 'string' ? { label: option } : option) }));
  const waiting = () => listed([...requests].map(([id, { method, params }]) => {
    if (method === 'item/tool/requestUserInput') return question(id, asked(params));
    if (method === 'item/commandExecution/requestApproval') return approval(id, 'Run this command?', [params.command, params.reason].filter(Boolean).join('\n'));
    if (method === 'item/fileChange/requestApproval') return approval(id, 'Change these files?', params.reason);
  }));
  return {
    info,
    async capture() {
      await recalled;
      const current = await thread();
      offered ??= rpc.call('model/list', { limit: 100 }).then(result => { if (Array.isArray(result?.data)) models = result.data.filter((item: any) => typeof item?.model === 'string'); }, () => {});
      state.model ??= current.model ?? undefined; state.effort ??= current.reasoningEffort ?? undefined;
      info.settings = codexSettings(models, chosen, state);
      if (current.name) info.name = sourceName('Codex · ' + current.name);
      const turns = current.turns ?? [];
      activeTurn = turns.find((turn: any) => turn.status === 'inProgress')?.id;
      info.status = activeTurn ? 'working' : 'ready';
      info.waiting = waiting();
      const sections = turns.slice(-25).flatMap((turn: any) => [
        ...turn.items.map(itemText).filter(Boolean),
        ...(turn.error ? ['Error\n' + turn.error.message] : []),
      ]);
      for (const [id, request] of requests) {
        const p = request.params;
        if (request.method === 'item/tool/requestUserInput') {
          sections.push('Question ' + id + '\n' + JSON.stringify(p.questions) + '\nReply /answer ' + id + ' {"question-id":["answer"]}');
        } else sections.push('Approval ' + id + '\n' + (p.command || p.reason || request.method) + '\n/approve ' + id + ' or /decline ' + id);
      }
      const partial = [...streaming].filter(([id]) => !turns.some((turn: any) => turn.items.some((item: any) => item.id === id && itemText(item)))).map(([, text]) => text);
      const text = [current.name || 'Codex conversation', 'Session ' + threadId, activeTurn ? 'Working…' : 'Ready for a follow-up', ...sections, ...partial,
        lastError, draft ? 'Draft\n' + draft : '', 'Commands /new · /stop'].filter(Boolean).join('\n\n').slice(-65_536);
      if (text === previous) return;
      previous = text;
      const messages = recent([...turns.slice(-25).flatMap((turn: any): Entry[] => [...turn.items.flatMap(itemEntries).filter((entry: Entry) => entry.text),
        ...(turn.error ? [{ who: 'step' as const, text: 'Problem', detail: turn.error.message }] : [])]),
        ...partial.map((text): Entry => ({ who: 'assistant', text })), ...(lastError ? [{ who: 'step' as const, text: 'Problem', detail: lastError }] : [])]);
      return { type: 'screen', sourceId, text, messages };
    },
    async input(message) {
      if (message.type === 'key') {
        if (message.key === 'C-c' || message.key === 'Escape') { if (activeTurn) await rpc.call('turn/interrupt', { threadId, turnId: activeTurn }); return; }
        if (message.key === 'Backspace') { draft = [...draft].slice(0, -1).join(''); return; }
        if (message.key !== 'Enter') throw new Error('Use the message box to send a follow-up.');
      } else if (message.type !== 'input') throw new Error('This AI session accepts text.');
      if (message.type === 'input') draft = message.enter ? message.text ?? '' : draft + (message.text ?? '');
      if (message.type === 'input' && !message.enter) return;
      const text = draft.trim();
      if (!text) return;
      if (text === '/new') { threadId = 'new'; resumed = false; requests.clear(); lastError = ''; draft = ''; await thread(); return; }
      if (text === '/stop') { if (activeTurn) await rpc.call('turn/interrupt', { threadId, turnId: activeTurn }); draft = ''; return; }
      const setting = settingCommand(text);
      if (setting) {
        draft = '';
        await recalled;
        const { id, value } = setting;
        if (!codexSettings(models, chosen, state).some(item => item.id === id && item.options.some(option => option.value === value))) throw new Error('Codex does not offer that here.');
        const next = { ...chosen, [id]: value }, effort = next.effort ?? state.effort, model = models.find(item => item.model === value);
        // Models differ in how deeply they can reason.
        if (id === 'model' && effort && !model?.supportedReasoningEfforts?.some((item: any) => item.reasoningEffort === effort)) next.effort = model?.defaultReasoningEffort;
        chosen = next;
        await remember('codex', cwd, next);
        return;
      }
      const decision = /^\/(approve|decline|answer) (\S+)(?: ([\s\S]+))?$/.exec(text);
      if (decision) {
        const request = requests.get(decision[2]);
        if (!request) throw new Error('That request has already been resolved.');
        if (decision[1] === 'answer') {
          if (request.method !== 'item/tool/requestUserInput') throw new Error('This is an approval request.');
          rpc.answer(request.id, { answers: Object.fromEntries(answersTo(asked(request.params), decision[3]).map(item => [item.id, { answers: item.answers }])) });
        } else {
          if (!['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(request.method)) throw new Error('Respond to this request in VS Code.');
          rpc.answer(request.id, { decision: decision[1] === 'approve' ? 'accept' : 'decline' });
        }
        requests.delete(decision[2]); draft = ''; return;
      }
      if (!resumed) {
        try { report(await rpc.call('thread/resume', { threadId })); }
        catch (error) {
          if (!(error instanceof Error) || !error.message.includes('active writer')) throw error;
          const owner = await connect(threadId);
          try { report(await owner.call('thread/resume', { threadId })); }
          catch {
            owner.close();
            throw new Error('This conversation is still owned by the old VS Code connection. Reload that VS Code window once to activate shared sessions, then resend your message.');
          }
          rpc.close(); rpc = owner; rpc.onMessage = receive;
        }
        resumed = true;
      }
      const input = [{ type: 'text', text }];
      if (activeTurn) {
        // Added to the work in progress. If that ended a moment ago, it starts the next turn instead.
        const working = activeTurn;
        try { await rpc.call('turn/steer', { threadId, input, expectedTurnId: working }); draft = ''; return; }
        catch {
          const turns = (await thread()).turns ?? [];
          activeTurn = turns.find((turn: any) => turn.status === 'inProgress')?.id;
          if (activeTurn) throw new Error('Codex cannot take a message during this step. Send it again in a moment, or send /stop.');
        }
      }
      await recalled;
      const used = chosen, overrides = codexOverrides(used, state);
      await rpc.call('turn/start', { threadId, input, ...overrides });
      state = { ...state, ...overrides };
      if (chosen === used) chosen = {};
      draft = ''; lastError = '';
    },
    async close() { rpc.close(); },
  };
}

export async function shareCodex(threadId: string, cwd = process.cwd()) {
  const rpc = await connectCodexSession(threadId);
  const source = codexSource(rpc, threadId, cwd);
  try {
    await shareSource(source);
  } finally { await source.close(); }
}
