import type { Readable } from 'node:stream';

// Splits at line feeds and at nothing else. Text in JSON may contain other characters that readline takes for a line's end.
export function eachLine(stream: Readable, receive: (line: Buffer) => void) {
  let parts: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
      receive(Buffer.concat([...parts, chunk.subarray(start, end + 1)]));
      parts = []; start = end + 1;
    }
    if (start < chunk.length) parts.push(chunk.subarray(start));
  });
  stream.on('end', () => { if (parts.length) receive(Buffer.concat([...parts, Buffer.from('\n')])); parts = []; });
}
