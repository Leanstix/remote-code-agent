export const rate = 16_000;

// Phones send one byte for each sample, spaced the way telephones do it. That halves what they upload.
const expanded = Float32Array.from({ length: 256 }, (_, byte) => {
  const value = ~byte & 255, size = (((value & 15) << 3) + 132 << (value >> 4 & 7)) - 132;
  return (value & 128 ? -size : size) / 32768;
});
export const fromMulaw = (bytes: Uint8Array) => Float32Array.from(bytes, byte => expanded[byte]);

function loudness(samples: Float32Array, start: number, length: number) {
  let sum = 0;
  for (let i = start; i < start + length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / length);
}
const moment = rate / 10;
// Whisper makes up words when it is given silence.
export function silent(samples: Float32Array) {
  for (let start = 0; start + moment <= samples.length; start += moment) if (loudness(samples, start, moment) > 0.003) return false;
  return true;
}

// Whisper hears 30 seconds at a time. This finds the quietest moment to part a longer recording, so no word is cut in two.
export const longest = 28 * rate, shortest = 15 * rate;
export function quietest(samples: Float32Array) {
  let best = shortest, level = Infinity;
  for (let start = shortest; start + 2 * moment <= longest; start += moment / 2) {
    const value = loudness(samples, start, 2 * moment);
    if (value < level) { level = value; best = start + moment; }
  }
  return best;
}
