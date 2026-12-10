#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { pair } from './pair.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  server: { type: 'string' }, help: { type: 'boolean' },
} });
try {
  if (positionals[0] === 'pair' && values.server) await pair(values.server);
  else {
    console.log('remote-code pair --server https://your-server.example');
    if (positionals.length && !values.help) process.exitCode = 1;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
