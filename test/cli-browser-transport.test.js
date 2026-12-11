'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { main } = require('../cli');

async function run(flags, fetch) {
  let stdout = ''; let stderr = '';
  const code = await main(['extract', 'posts', 'https://www.tiktok.com/@creator', ...flags], {
    recordHistory: false,
    options: { mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0, fetch },
    stdout: { write: value => { stdout += value; } },
    stderr: { write: value => { stderr += value; } },
  });
  return { code, stdout, stderr };
}

test('browser transport CLI selection is accepted with HTTP-only extraction', async () => {
  for (const flags of [['--browser-transport', 'guarded'], ['--browser-transport=native']]) {
    let requests = 0;
    const result = await run(flags, async () => {
      requests++;
      return new Response('<p>No posts</p>', { headers: { 'content-type': 'text/html' } });
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(requests, 1);
    assert.deepEqual(JSON.parse(result.stdout).posts, []);
  }
});

test('invalid or missing browser transport values fail before any request', async () => {
  let requests = 0;
  const fetch = async () => { requests++; throw new Error('must not fetch'); };
  for (const flags of [['--browser-transport', 'other'], ['--browser-transport']]) {
    const result = await run(flags, fetch);
    assert.equal(result.code, 2, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /browser.?transport|browserTransport/i);
  }
  assert.equal(requests, 0);
});
