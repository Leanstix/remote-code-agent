import { fork, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadModel, modelDirectory, modelProgress, type ModelFile } from './model.js';
import { rate } from './audio.js';
import type { Heard, Part } from './worker.js';

// Whisper base, smaller than its original by using whole numbers. This exact version is the only one accepted.
const origin = 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/bb53ee204431c90d314c1cc08d28d23e5b7927cc/';
const whisper: ModelFile[] = [
  { name: 'base-tokens.txt', size: 816_730, sha256: 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126' },
  { name: 'base-encoder.int8.onnx', size: 29_120_534, sha256: '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11' },
  { name: 'base-decoder.int8.onnx', size: 130_672_026, sha256: '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d' },
];
export const longestDictation = 5 * 60 * rate;

export type Dictation = {
  // How much of what it needs is on this computer, from 0 to 100. Undefined where it cannot run at all.
  progress(): number | undefined;
  prepare(): Promise<void>;
  // The text, once the last part is in.
  hear(part: Part): Promise<string | undefined>;
  close(): void;
};

// The engine comes as a separate package for each kind of computer, and not for every kind.
function engineHere() {
  try {
    const engine = createRequire(import.meta.url).resolve('sherpa-onnx-node');
    createRequire(engine).resolve(`sherpa-onnx-${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}/package.json`);
    return true;
  } catch { return false; }
}

export function localDictation({ files = whisper, from = origin, directory = modelDirectory(), available = engineHere(),
  worker = fileURLToPath(new URL('./worker' + extname(import.meta.url), import.meta.url)), idle = 60_000, pause = 1000 } = {}): Dictation {
  let here = 0, preparing: Promise<void> | undefined, child: ChildProcess | undefined;
  const stop = new AbortController(), lengths = new Map<string, number>();
  // Recordings whose beginning was lost with the process that had it. Their rest alone would be a wrong message.
  const lost = new Set<string>();
  const parts = new Map<string, { next: number; text?: Promise<string | undefined> }>();
  const waiting = new Map<string, { resolve(text: string): void; reject(error: Error): void }>();
  const look = async () => { here = await modelProgress(files, directory); };
  if (available) void look();

  function start() {
    const started = fork(worker, [directory, String(idle)], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const ended = () => {
      if (child !== started) return;
      child = undefined;
      for (const id of lengths.keys()) lost.add(id);
      lengths.clear();
      for (const item of waiting.values()) item.reject(new Error('Your computer stopped turning speech into text. Try again.'));
      waiting.clear();
    };
    started.on('message', ({ id, text }: Heard) => { waiting.get(id)?.resolve(text); waiting.delete(id); });
    started.on('error', ended); started.on('exit', ended);
    return started;
  }
  async function take(part: Part) {
    if (here !== 100) throw new Error('Dictation is not set up on this computer yet.');
    if (lost.has(part.id)) { if (part.last) lost.delete(part.id); throw new Error('Your computer lost the beginning of this recording. Try again.'); }
    const length = (lengths.get(part.id) ?? 0) + part.audio.length;
    if (length > longestDictation) { lengths.delete(part.id); throw new Error('Dictate at most 5 minutes at a time.'); }
    child ??= start();
    const text = part.last ? new Promise<string>((resolve, reject) => waiting.set(part.id, { resolve, reject })) : undefined;
    if (part.last) lengths.delete(part.id); else lengths.set(part.id, length);
    child.send(part, error => { if (error) { waiting.get(part.id)?.reject(new Error('Your computer could not take the recording. Try again.')); waiting.delete(part.id); } });
    return text;
  }
  return {
    progress: () => available ? here : undefined,
    async prepare() {
      if (!available) throw new Error('Dictation does not run on this computer.');
      await look();
      if (here === 100) return;
      // Answered once the download runs. How far it is shows in `progress`.
      let begun!: () => void;
      const running = new Promise<void>(resolve => { begun = resolve; });
      if (!preparing) {
        const watch = setInterval(() => void look(), 1000);
        console.log('Downloading what dictation needs, about 160 MB. This happens once.');
        preparing = downloadModel(files, from, () => begun(), stop.signal, directory, pause)
          .then(() => console.log('Dictation is ready.'))
          .catch(error => { if (!stop.signal.aborted) console.error('Dictation could not be set up. ' + error.message); throw new Error('Your computer could not download what dictation needs. Check its connection and try again.'); })
          .finally(async () => { clearInterval(watch); preparing = undefined; await look(); });
        preparing.catch(() => {});
      } else begun();
      await Promise.race([running, preparing]);
    },
    async hear(part) {
      if (part.part === undefined) return take(part);
      // Parts are sent again when nobody knows whether they arrived. Each counts once, and the text can be asked for again.
      const known = parts.get(part.id) ?? { next: 0 };
      if (part.part < known.next) return part.last ? known.text : undefined;
      if (part.part > known.next) throw new Error('Your computer lost the beginning of this recording. Try again.');
      known.next++; parts.delete(part.id); parts.set(part.id, known);
      if (parts.size > 20) parts.delete(parts.keys().next().value!);
      const text = take(part);
      if (part.last) { known.text = text; text.catch(() => {}); }
      return text;
    },
    close() { stop.abort(); child?.kill(); },
  };
}
