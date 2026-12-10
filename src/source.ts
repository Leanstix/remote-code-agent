export type SourceInfo = {
  id: string;
  name: string;
  kind: 'terminal' | 'window';
  interactive: boolean;
};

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

export type SharedSource = {
  info: SourceInfo;
  capture(): Promise<SourceMessage | undefined>;
  input(message: SourceInput): Promise<void>;
  close(): Promise<void>;
};
