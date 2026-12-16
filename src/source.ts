import type { Waiting } from './assistants/conversation.js';
import type { Setting } from './assistants/settings.js';

export type SourceInfo = {
  id: string;
  name: string;
  kind: 'terminal' | 'window' | 'chat';
  interactive: boolean;
  // Set only where the workstation can be kept from locking itself.
  keepUnlocked?: boolean;
  aiWorkspace?: boolean;
  workspaceId?: string;
  provider?: 'codex' | 'claude';
  sessionId?: string;
  status?: 'working' | 'ready';
  // Where else on the workstation this conversation is open. It can be watched from here, but not replied to.
  openIn?: string;
  waiting?: Waiting[];
  settings?: Setting[];
  // Set where spoken messages can be turned into text: how much of what that needs is here, from 0 to 100.
  dictation?: number;
};

// The relay rejects longer names, and assistants often put long task summaries in terminal titles.
export const sourceName = (value: string) => value.trim().slice(0, 160) || 'Shared source';

export type SourceMessage = { type: string; sourceId: string; [key: string]: unknown };
export type SourceInput = {
  type: 'input' | 'key' | 'pointer' | 'scroll' | 'drag';
  text?: string;
  enter?: boolean;
  key?: string;
  x?: number;
  y?: number;
  frameId?: number;
  button?: 'left' | 'right';
  modifiers?: ('Control' | 'Alt' | 'Shift' | 'Meta' | 'Primary')[];
  deltaX?: number;
  deltaY?: number;
  points?: { x: number; y: number }[];
  durationMs?: number;
};

// A capture that may succeed on the next attempt, unlike a closed window or terminal.
export class TemporaryCaptureError extends Error {}

export type SharedSource = {
  info: SourceInfo;
  capture(): Promise<SourceMessage | undefined>;
  input(message: SourceInput): Promise<void | { openedSourceId: string }>;
  keepUnlocked?(on: boolean): Promise<void>;
  close(): Promise<void>;
};

export type SourceCollection = {
  sources(): SharedSource[];
  remove?(id: string): Promise<void>;
  close(): Promise<void>;
};
