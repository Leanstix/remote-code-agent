export type SourceInfo = {
  id: string;
  name: string;
  kind: 'terminal' | 'window';
  interactive: boolean;
};

export type SourceMessage = { type: string; sourceId: string; [key: string]: unknown };
export type SourceInput = {
  type: 'input' | 'key' | 'pointer';
  text?: string;
  enter?: boolean;
  key?: string;
  x?: number;
  y?: number;
  frameId?: number;
  button?: 'left' | 'right';
};

export type SharedSource = {
  info: SourceInfo;
  capture(): Promise<SourceMessage | undefined>;
  input(message: SourceInput): Promise<void>;
  close(): Promise<void>;
};
