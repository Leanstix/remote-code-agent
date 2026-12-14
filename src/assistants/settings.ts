import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { configPath } from '../config.js';

export type SettingId = 'permissions' | 'model' | 'effort';
export type Option = { value: string; label: string; about?: string };
// Something about an assistant that can be changed from the apps. `value` is missing when the computer uses something not listed.
export type Setting = { id: SettingId; value?: string; options: Option[] };
export type Chosen = Partial<Record<SettingId, string>>;

const cut = (value: string, max: number) => value.length > max ? value.slice(0, max - 1) + '…' : value;
export function setting(id: SettingId, value: string | undefined, offered: Option[]): Setting[] {
  const options = offered.filter(option => /^[^\s-]\S{0,99}$/.test(option.value) && option.label).slice(0, 40)
    .map(option => ({ value: option.value, label: cut(option.label, 100), ...(option.about ? { about: cut(option.about, 300) } : {}) }));
  return options.length ? [{ id, ...(options.some(option => option.value === value) ? { value } : {}), options }] : [];
}

const depths: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum' };
export const depth = (value: string) => depths[value] ?? value[0].toUpperCase() + value.slice(1);

export function settingCommand(text: string) {
  const found = /^\/set (permissions|model|effort) (\S{1,100})$/.exec(text);
  return found ? { id: found[1] as SettingId, value: found[2] } : undefined;
}

// What was chosen for each project, kept beside this computer's pairing. Projects cannot supply or change it themselves.
type Saved = Record<string, Partial<Record<'claude' | 'codex', Chosen>>>;
const path = () => join(dirname(configPath()), 'assistants.json');
async function load(): Promise<Saved> {
  let text: string;
  try { text = await readFile(path(), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Not a list of projects');
  return value;
}
// Anything unreadable or not offered is left out, so the assistant then asks as it normally would.
export async function remembered(provider: 'claude' | 'codex', cwd: string, permissions: string[]): Promise<Chosen> {
  const saved = (await load().catch((): Saved => ({})))[cwd]?.[provider];
  const word = (value: unknown) => typeof value === 'string' && /^[^\s-]\S{0,99}$/.test(value) ? value : undefined;
  const chosen: Chosen = { permissions: permissions.find(value => value === saved?.permissions), model: word(saved?.model), effort: word(saved?.effort) };
  return Object.fromEntries(Object.entries(chosen).filter(([, value]) => value));
}
let writing = Promise.resolve();
export function remember(provider: 'claude' | 'codex', cwd: string, chosen: Chosen) {
  const write = async () => {
    const saved = await load().catch(() => { throw new Error(`Changed for this conversation only. ${path()} could not be read.`); });
    saved[cwd] = { ...saved[cwd], [provider]: { ...saved[cwd]?.[provider], ...chosen } };
    await mkdir(dirname(path()), { recursive: true, mode: 0o700 });
    const temporary = `${path()}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, path());
  };
  const done = writing.then(write);
  writing = done.catch(() => {});
  return done;
}
