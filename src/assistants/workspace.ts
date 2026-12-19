import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { latestFirst, type SavedSession } from './sessions.js';
import { codexSource, listCodexSessions } from './codex.js';
import { claudeSource, listClaudeSessions } from './claude.js';
import { connectCodexSession } from './ide-servers.js';
import { shareSources } from '../share.js';
import { sourceName, type SharedSource, type SourceCollection } from '../source.js';

export type Provider = 'codex' | 'claude';
export const everyProvider = ['codex', 'claude'] as const;
export type Session = { provider: Provider } & SavedSession;
export const workspaceProviders = {
  async list(provider: Provider, cwd: string): Promise<Session[]> {
    const sessions: SavedSession[] = provider === 'codex' ? await listCodexSessions(cwd) : await listClaudeSessions(cwd);
    return sessions.slice(0, 100).map(({ id, name, updated, status, openIn }) => ({ provider, id, name: (name || 'Conversation').slice(0, 160), updated, status, openIn }));
  },
  async open(provider: Provider, id: string, cwd: string): Promise<SharedSource> {
    if (provider === 'claude') return claudeSource(id, cwd);
    const rpc = await connectCodexSession(id);
    return codexSource(rpc, id, cwd);
  },
};

// One explicit project share. Clients choose conversations without gaining access
// to arbitrary directories, executables, or another project's conversations.
export function aiWorkspace(cwd: string, providers = workspaceProviders, options: { acquire?: () => () => void; refresh?: () => Promise<unknown> } = {}): SourceCollection {
  const id = randomUUID();
  const children = new Map<string, SharedSource>();
  const lists = new Map<Provider, Session[]>(), errors = new Map<Provider, string>();
  const sessions = () => everyProvider.flatMap(provider => lists.get(provider) ?? []).sort(latestFirst);
  let updated = 0;
  let previous = '';
  let looking: Promise<void> | undefined;
  let closing = false;
  function refresh() {
    if (looking || Date.now() - updated < 15_000) return looking;
    looking = Promise.all(everyProvider.map(async provider => {
      try { lists.set(provider, (await providers.list(provider, cwd)).filter(session => /^[a-zA-Z0-9_-]{1,100}$/.test(session.id))); errors.delete(provider); }
      catch (error) { lists.delete(provider); errors.set(provider, provider + ': ' + (error as Error).message); }
    })).then(() => { updated = Date.now(); looking = undefined; });
    return looking;
  }
  const manager: SharedSource = {
    info: { id, name: sourceName('AI workspace · ' + basename(cwd)), kind: 'chat', interactive: true, aiWorkspace: true },
    async capture() {
      const found = refresh();
      // Codex can take many seconds to list its conversations. Everything else that is shared goes on meanwhile.
      if (!lists.size && !errors.size) await Promise.race([found, setTimeout(1000, undefined, { ref: false })]);
      // When each was used only decides the order. Sending it would repeat the whole list at every word an assistant writes.
      const catalog = sessions().slice(0, 244).map(({ updated, ...session }) => session);
      for (const child of children.values()) {
        if (child.info.provider && child.info.sessionId && !catalog.some(session => session.provider === child.info.provider && session.id === child.info.sessionId)) {
          catalog.push({ provider: child.info.provider, id: child.info.sessionId, name: child.info.name });
        }
      }
      const text = [manager.info.name, 'Start a new Claude Code or Codex session, or continue a conversation below.', ...errors.values()].join('\n\n');
      const snapshot = JSON.stringify({ text, sessions: catalog });
      if (snapshot === previous) return;
      previous = snapshot;
      return { type: 'screen', sourceId: id, text, sessions: catalog };
    },
    async input(message) {
      if (message.type !== 'input' || !message.enter) throw new Error('Choose New Claude Code, New Codex, or a conversation.');
      if (closing) throw new Error('This workspace is closing.');
      if (message.text === '/refresh') { await options.refresh?.(); updated = 0; await refresh(); return; }
      const close = /^\/close ([a-zA-Z0-9_-]{1,100})$/.exec(message.text ?? '');
      if (close) {
        const source = children.get(close[1]);
        if (!source) throw new Error('That share is already closed.');
        children.delete(close[1]); await source.close(); return;
      }
      const command = /^\/(new|open) (codex|claude)(?: ([a-zA-Z0-9_-]{1,100}))?$/.exec(message.text ?? '');
      if (!command || (command[1] === 'open' ? !command[3] : !!command[3])) throw new Error('Choose a provider and a conversation from this workspace.');
      const provider = command[2] as Provider;
      const selected = command[1] === 'new' ? 'new' : command[3];
      const existing = [...children.values()].find(source => source.info.provider === provider && source.info.sessionId === selected);
      if (existing) return { openedSourceId: existing.info.id };
      if (selected !== 'new') {
        const known = () => sessions().some(session => session.provider === provider && session.id === selected);
        if (!known()) await refresh();
        if (!known()) throw new Error('That conversation is not in this shared project. Refresh the list.');
      }
      if (children.size >= 12) throw new Error('This workspace already has 12 open shares. Stop sharing an unused conversation first.');
      const release = options.acquire?.();
      let source: SharedSource | undefined;
      try {
        source = await providers.open(provider, selected, cwd);
        source.info.workspaceId = id;
        const first = await source.capture();
        const capture = source.capture.bind(source);
        let initial = first;
        source.capture = async () => {
          if (initial) { const frame = initial; initial = undefined; return frame; }
          return capture();
        };
        if (closing) throw new Error('This workspace is closing.');
        children.set(source.info.id, source);
        return { openedSourceId: source.info.id };
      } catch (error) { await source?.close(); throw error; } finally { release?.(); }
    },
    async close() {},
  };
  return {
    sources: () => [manager, ...children.values()],
    async remove(sourceId) {
      const source = children.get(sourceId);
      children.delete(sourceId);
      await source?.close();
    },
    async close() {
      closing = true;
      await Promise.allSettled([...children.values()].map(source => source.close()));
      children.clear();
    },
  };
}

export async function shareAIWorkspace(cwd: string) {
  await shareSources(aiWorkspace(cwd));
}
