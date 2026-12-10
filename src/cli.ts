#!/usr/bin/env node
import { parseArgs } from 'node:util';

const { positionals } = parseArgs({ allowPositionals: true });
console.log('Remote Code workstation agent');
console.log('Commands coming next: pair, panes, share');
if (positionals.length) process.exitCode = 1;
