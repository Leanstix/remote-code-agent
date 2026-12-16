import { createRequire } from 'node:module';
import { availableParallelism, constants, setPriority } from 'node:os';
import { join } from 'node:path';
import { fromMulaw, longest, quietest, rate, silent } from './audio.js';

// Runs apart from the agent: turning speech into text takes hundreds of megabytes and whole seconds of computing.
export type Part = { id: string; audio: Uint8Array; last: boolean; language?: string; part?: number };
export type Heard = { id: string; text: string };

const languages = new Set('en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su'.split(' '));
const directory = process.argv[2], idle = Number(process.argv[3] ?? 60_000);
try { setPriority(constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* It is only slower to make room for others then. */ }
const { OfflineRecognizer } = createRequire(import.meta.url)('sherpa-onnx-node');

let recognizer: any, spoken: string | undefined;
function listen(samples: Float32Array, language: string): string {
  if (silent(samples)) return '';
  if (!recognizer || spoken !== language) {
    recognizer = new OfflineRecognizer({ featConfig: { sampleRate: rate, featureDim: 80 }, modelConfig: { provider: 'cpu', debug: 0,
      numThreads: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))), tokens: join(directory, 'base-tokens.txt'),
      whisper: { encoder: join(directory, 'base-encoder.int8.onnx'), decoder: join(directory, 'base-decoder.int8.onnx'), language, task: 'transcribe' } } });
    spoken = language;
  }
  const stream = recognizer.createStream();
  stream.acceptWaveform({ samples, sampleRate: rate });
  recognizer.decode(stream);
  const text: string = recognizer.getResult(stream).text.trim();
  // Sounds without words come out as a note such as [Music].
  return /^[[(][^\])]*[\])]$/.test(text) ? '' : text;
}

const recordings = new Map<string, { samples: Float32Array; texts: string[] }>();
// A recording may pause for a while when the network does. Its beginning is kept meanwhile.
const rest = () => setTimeout(() => process.exit(), recordings.size ? Math.max(idle, 600_000) : idle);
let quiet = rest();
process.on('message', ({ id, audio, last, language = '' }: Part) => {
  clearTimeout(quiet);
  const recording = recordings.get(id) ?? { samples: new Float32Array(), texts: [] }, more = fromMulaw(audio);
  const samples = new Float32Array(recording.samples.length + more.length);
  samples.set(recording.samples); samples.set(more, recording.samples.length);
  recording.samples = samples;
  const spokenIn = languages.has(language) ? language : '';
  // Long recordings are worked on while they are still being made, so that little is left to wait for at the end.
  while (recording.samples.length >= longest) {
    const end = quietest(recording.samples);
    recording.texts.push(listen(recording.samples.slice(0, end), spokenIn));
    recording.samples = recording.samples.slice(end);
  }
  if (last) {
    recording.texts.push(listen(recording.samples, spokenIn));
    recordings.delete(id);
    process.send!({ id, text: recording.texts.filter(Boolean).join(' ') } satisfies Heard);
  } else recordings.set(id, recording);
  quiet = rest();
});
process.on('disconnect', () => process.exit());
