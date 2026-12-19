import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { listCodexSessions, codexSource } from './codex.js';
import { claudeSource, listAllClaudeSessions } from './claude.js';
import { claudeProcesses } from './claude-live.js';
import { transcriptPath, transcriptProject } from './claude-transcript.js';
import { connectCodexSession } from './ide-servers.js';
import { aiWorkspace, everyProvider, type Provider, type Session, workspaceProviders } from './workspace.js';
import { sourceName, type SourceCollection } from '../source.js';
import { shareSources } from '../share.js';
import { setMaxListeners } from 'node:events';

type LocatedSession = Session & { cwd: string };
const defaults = {
  async discover(provider: Provider): Promise<LocatedSession[]> {
    const sessions = provider === 'codex' ? await listCodexSessions() : await listAllClaudeSessions();
    return sessions.map(session => ({ ...session, provider }));
  },
  async open(provider: Provider, id: string, cwd: string) {
    if (id === 'new') return workspaceProviders.open(provider, id, cwd);
    // Recheck at attachment time: a stale catalog must never route to a different project.
    if (provider === 'claude') {
      const recorded = await transcriptProject(transcriptPath(cwd, id));
      if (recorded !== cwd && (recorded || !(await claudeProcesses(cwd)).has(JSON.stringify([cwd, id])))) {
        throw new Error('That Claude conversation no longer belongs to this workspace.');
      }
      return claudeSource(id, cwd);
    }
    const rpc = await connectCodexSession(id);
    try {
      const result = await rpc.call('thread/read', { threadId: id, includeTurns: false });
      if (typeof result.thread?.cwd !== 'string' || resolve(result.thread.cwd) !== cwd) throw new Error('That Codex conversation no longer belongs to this workspace.');
      return codexSource(rpc, id, cwd);
    } catch (error) { rpc.close(); throw error; }
  },
};

// Existing relays allow 32 sources per connection and 16 connections per device.
// Keep each manager and its children on the same connection. Eight managers leave
// room for 24 opened conversations per lane, with independent limits per project.
const managersPerLane = 8, maxLanes = 16, maxSources = 32;
type Lane = { collection: SourceCollection; projects: SourceCollection[]; acquire(): () => void };

function makeLane(): Lane {
  const projects: SourceCollection[] = [];
  let pending = 0;
  const collection: SourceCollection = {
    sources: () => projects.flatMap(project => project.sources()),
    async remove(id) {
      const project = projects.find(project => project.sources().some(source => source.info.id === id));
      await project?.remove?.(id);
    },
    async close() { await Promise.allSettled(projects.map(project => project.close())); },
  };
  return { collection, projects, acquire() {
    if (pending + collection.sources().length - projects.length + managersPerLane >= maxSources) throw new Error('Too many conversations are open on this connection. Close one first.');
    pending++;
    return () => { pending--; };
  } };
}

export function aiWorkspaces(seeds: string[], providers = defaults, onLane: (collection: SourceCollection) => void = () => {}, report = console.error) {
  const projects = new Map<string, SourceCollection>(), lanes: Lane[] = [];
  const catalogs = new Map<Provider, Map<string, Session[]>>(), errors = new Map<Provider, Error>();
  const pending = new Map<Provider, Promise<void>>(), refreshed = new Map<Provider, number>();
  let closed = false, limitReported = false;
  function lane() {
    // Reserve all eight manager slots even before discovery finishes so opening
    // conversations cannot starve workspaces discovered later.
    if (lanes.length >= maxLanes) return;
    const next = makeLane();
    lanes.push(next);
    onLane(next.collection);
    return next;
  }
  lane();
  function updateNames() {
    for (const [cwd, project] of projects) {
      const name = basename(cwd) || cwd;
      const duplicate = [...projects.keys()].some(other => other !== cwd && basename(other) === name);
      project.sources()[0].info.name = sourceName('AI workspace · ' + name + (duplicate ? ' · ' + dirname(cwd) : ''));
    }
  }
  function add(cwd: string) {
    if (closed || !isAbsolute(cwd)) return;
    cwd = resolve(cwd);
    if (projects.has(cwd)) return;
    const target = lanes.find(lane => lane.projects.length < managersPerLane) ?? lane();
    if (!target) {
      if (!limitReported) report('Remote Code reached the relay limit of 128 AI workspaces. Stop sharing and use --ai-workspace --cwd to share a specific additional project.');
      limitReported = true;
      return;
    }
    const project = aiWorkspace(cwd, {
      async list(provider) {
        await discover(provider);
        if (errors.has(provider)) throw errors.get(provider);
        return catalogs.get(provider)?.get(cwd) ?? [];
      },
      open: providers.open,
    }, { acquire: target.acquire, refresh: () => Promise.all(everyProvider.map(provider => discover(provider, true))) });
    projects.set(cwd, project);
    target.projects.push(project);
    updateNames();
  }
  function discover(provider: Provider, force = false) {
    if (closed) return Promise.resolve();
    const running = pending.get(provider);
    if (running) return running;
    if (!force && Date.now() - (refreshed.get(provider) ?? 0) < 15_000) return Promise.resolve();
    const work = Promise.resolve().then(() => providers.discover(provider)).then(sessions => {
      if (closed) return;
      const byProject = new Map<string, Session[]>();
      for (const { cwd, id, name, updated, status, openIn } of sessions) {
        if (typeof cwd !== 'string' || !isAbsolute(cwd) || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) continue;
        const path = resolve(cwd), list = byProject.get(path) ?? [];
        if (list.some(session => session.id === id)) continue;
        list.push({ provider, id, name: (name || 'Conversation').slice(0, 160), updated, status, openIn });
        byProject.set(path, list);
      }
      catalogs.set(provider, byProject);
      errors.delete(provider);
      for (const cwd of byProject.keys()) add(cwd);
    }).catch(error => {
      if (!closed) { errors.set(provider, error instanceof Error ? error : new Error(String(error))); report(provider + ': ' + (error as Error).message); }
    }).finally(() => { refreshed.set(provider, Date.now()); pending.delete(provider); });
    pending.set(provider, work);
    return work;
  }
  for (const cwd of seeds) add(cwd);
  return {
    collections: () => lanes.map(lane => lane.collection),
    async refresh(force = false) { await Promise.all(everyProvider.map(provider => discover(provider, force))); },
    async close() { closed = true; await Promise.allSettled(lanes.map(lane => lane.collection.close())); },
  };
}

// One local command supervises every lane. A rejected pairing or Ctrl+C closes
// all connections and attached conversations, not merely the foreground project.
export async function shareAllAIWorkspaces(seeds: string[], share = (collection: SourceCollection, signal: AbortSignal) => shareSources(collection, {}, undefined, signal)) {
  const stop = new AbortController(), tasks: Promise<void>[] = [];
  setMaxListeners(maxLanes + 1, stop.signal);
  const shutdown = () => stop.abort();
  let failure: unknown;
  process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
  const scope = aiWorkspaces(seeds, defaults, collection => {
    if (stop.signal.aborted) return;
    const task = Promise.resolve().then(() => share(collection, stop.signal)).catch(error => {
      failure ??= error; shutdown();
    });
    tasks.push(task);
  });
  console.log('Sharing discovered Codex and Claude Code workspaces on this computer. Ctrl+C stops all AI workspace sharing.');
  void scope.refresh();
  const timer = setInterval(() => void scope.refresh(), 15_000);
  try {
    if (!stop.signal.aborted) await new Promise<void>(resolve => stop.signal.addEventListener('abort', () => resolve(), { once: true }));
  } finally {
    clearInterval(timer);
    await Promise.allSettled(tasks);
    await scope.close();
    process.removeListener('SIGINT', shutdown); process.removeListener('SIGTERM', shutdown);
  }
  if (failure) throw failure;
}
