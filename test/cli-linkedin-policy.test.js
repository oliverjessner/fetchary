'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { main } = require('../cli');
const api = require('../src');

test('CLI policy files configure shared LinkedIn limits and preserve JSON data', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fetchary-linkedin-cli-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'policy.json');
  await fs.writeFile(file, JSON.stringify({ minIntervalMs: 0, maxRequests: 2 }));
  let stdout = ''; let stderr = ''; let requests = 0;
  const code = await main(['extract', 'social-insights', 'https://www.linkedin.com/in/example', '--mode', 'http', '--linkedin-policy', file, '--json', '--no-history'], {
    options: { allowPrivateNetwork: true, fetch: async () => { requests++; return new Response('<h3 class="top-card-layout__first-subline">1,234 followers</h3>', { headers: { 'content-type': 'text/html' } }); } },
    stdout: { write: value => { stdout += value; } }, stderr: { write: value => { stderr += value; } },
  });
  assert.equal(code, 0, stderr); const result = JSON.parse(stdout);
  assert.equal(result.followers, 1234); assert.equal(result.linkedin.state, 'extracted');
  assert.equal(requests, 1); assert.equal(api.getLinkedInStatus().policy.minIntervalMs, 0);
  assert.equal(api.getLinkedInStatus().coordination, 'file');
});

test('invalid policy files fail before requests and cannot switch the cooldown directory', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fetchary-linkedin-cli-invalid-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'policy.json');
  for (const content of ['{broken', '{"concurrency":0}', '{"stateDir":"/PRIVATE_OTHER_DIRECTORY"}', 'x'.repeat(17000)]) {
    await fs.writeFile(file, content); let stderr = '';
    const code = await main(['extract', 'metadata', 'https://www.linkedin.com/in/example', '--linkedin-policy', file, '--json', '--no-history'], {
      options: { fetch: async () => assert.fail('invalid policy cannot start a request') },
      stdout: { write() {} }, stderr: { write: value => { stderr += value; } },
    });
    assert.equal(code, 2); assert.equal(JSON.parse(stderr).error, 'FetcharyValidationError');
    assert.doesNotMatch(stderr, /PRIVATE_OTHER_DIRECTORY/);
  }
});
