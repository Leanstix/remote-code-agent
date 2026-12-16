// A saved conversation as a workspace lists it. `updated` only puts them in order and is never sent.
export type SavedSession = { id: string; name: string; updated?: number; status?: 'working' | 'ready'; openIn?: string };

// Someone who picks up their phone is after what is open on the computer now, then what they did last.
const rank = (session: Omit<SavedSession, 'id' | 'name'>) => session.status === 'working' ? 2 : session.openIn ? 1 : 0;
export const latestFirst = (a: Omit<SavedSession, 'id' | 'name'>, b: Omit<SavedSession, 'id' | 'name'>) => rank(b) - rank(a) || (b.updated ?? 0) - (a.updated ?? 0);
