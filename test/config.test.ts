import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serverUrl } from '../src/config.js';

test('credentials can be sent only to HTTPS servers or local development origins', () => {
  assert.equal(serverUrl('https://example.com/'), 'https://example.com');
  assert.equal(serverUrl('http://localhost:3001'), 'http://localhost:3001');
  for (const url of ['http://example.com', 'https://user:pass@example.com', 'https://example.com/path']) {
    assert.throws(() => serverUrl(url));
  }
});
