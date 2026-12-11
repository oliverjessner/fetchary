'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { main } = require('../cli');
const { FetcharyBrowserError } = require('../src/errors');

const url = 'https://www.tiktok.com/@creator';
const secrets = ['AUTH_SECRET', 'COOKIE_SECRET', 'QUERY_SECRET', 'STACK_SECRET', 'PRIVATE_HEADER'];

function browserFailure(cause, extra = {}) {
  return new FetcharyBrowserError('browser navigation failed', {
    phase: 'navigation', cause, ...extra,
  });
}

async function extract(flags, failure) {
  let stdout = ''; let stderr = '';
  const code = await main(['extract', 'posts', url, ...flags], {
    recordHistory: false,
    options: {
      mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
      fetch: async () => { throw failure; },
    },
    stdout: { write: value => { stdout += value; } },
    stderr: { write: value => { stderr += value; } },
  });
  return { code, stdout, stderr };
}

function jsonError(result) {
  const line = result.stderr.trim().split('\n').find(value => value.startsWith('{'));
  assert.ok(line, result.stderr);
  return JSON.parse(line);
}

function privateCause(message) {
  const cause = new Error(`${message} https://user:AUTH_SECRET@private.example/QUERY_SECRET?token=QUERY_SECRET`);
  cause.headers = { authorization: 'Bearer AUTH_SECRET', cookie: 'COOKIE_SECRET', PRIVATE_HEADER: 'value' };
  cause.stack = 'STACK_SECRET';
  return cause;
}

function assertNoSecrets(value) {
  const output = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secrets) assert.ok(!output.includes(secret), secret);
}

test('non-verbose CLI JSON errors retain the exact legacy fields and HTTP wrapper exit code', async () => {
  const result = await extract(['--json'], browserFailure(privateCause('net::ERR_TUNNEL_CONNECTION_FAILED')));
  assert.equal(result.code, 3);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), {
    error: 'FetcharyFetchError',
    message: `could not fetch ${url}: browser navigation failed`,
  });
  assertNoSecrets(result.stderr);
});

test('verbose JSON reports a Chromium network reason without nested private error details', async () => {
  const result = await extract(['--json', '--verbose'], browserFailure(privateCause('net::ERR_TUNNEL_CONNECTION_FAILED')));
  assert.equal(result.code, 3);
  assert.equal(result.stdout, '');
  const output = jsonError(result);
  assert.equal(output.error, 'FetcharyFetchError');
  assert.equal(output.phase, 'navigation');
  assert.equal(output.reason, 'net::ERR_TUNNEL_CONNECTION_FAILED');
  assert.ok(!Object.hasOwn(output, 'cause'));
  assert.ok(!Object.hasOwn(output, 'headers'));
  assert.ok(!Object.hasOwn(output, 'stack'));
  assertNoSecrets(result.stderr);
});

test('verbose JSON exposes only the recognized protocol operation, safe status, phase and code', async () => {
  const result = await extract(['--json', '--verbose'], browserFailure(
    privateCause('Protocol error (Browser.setDownloadBehavior): request failed'),
    { status: 403, code: 'ECONNREFUSED' },
  ));
  assert.equal(result.code, 3);
  const output = jsonError(result);
  assert.equal(output.phase, 'navigation');
  assert.equal(output.status, 403);
  assert.equal(output.code, 'ECONNREFUSED');
  assert.equal(output.reason, 'protocol_error');
  assert.equal(output.operation, 'Browser.setDownloadBehavior');
  assertNoSecrets(result.stderr);
});

test('plain verbose errors append a safe Details object while preserving normal error output', async () => {
  const result = await extract(['--verbose'], browserFailure(privateCause('net::ERR_TUNNEL_CONNECTION_FAILED')));
  assert.equal(result.code, 3);
  assert.equal(result.stdout, '');
  const lines = result.stderr.trim().split('\n');
  assert.equal(lines[0], 'Extracting posts (http)');
  assert.equal(lines[1], `Error: could not fetch ${url}: browser navigation failed`);
  assert.ok(lines[2].startsWith('Details: '), result.stderr);
  const details = JSON.parse(lines[2].slice('Details: '.length));
  assert.equal(details.phase, 'navigation');
  assert.equal(details.reason, 'net::ERR_TUNNEL_CONNECTION_FAILED');
  assertNoSecrets(result.stderr);
});

test('unknown diagnostic fields and private protocol names are omitted from verbose JSON', async () => {
  const failure = browserFailure(privateCause('Protocol error (PRIVATE_HEADER.QUERY_SECRET): request failed'), {
    phase: 'AUTH_SECRET', status: 700, code: 'COOKIE_SECRET',
    reason: 'AUTH_SECRET', operation: 'PRIVATE_HEADER.QUERY_SECRET',
  });
  const result = await extract(['--json', '--verbose'], failure);
  assert.equal(result.code, 3);
  const output = jsonError(result);
  for (const key of ['phase', 'status', 'code', 'reason', 'operation']) assert.ok(!Object.hasOwn(output, key), key);
  assertNoSecrets(result.stderr);
});

test('verbose direct browser failures keep exit code four and flat JSON fields', async () => {
  let stderr = '';
  const failure = browserFailure(privateCause('Protocol error (Browser.setDownloadBehavior): request failed'));
  const code = await main(['browser', 'install', '--json', '--verbose'], {
    recordHistory: false,
    installBrowser: async () => { throw failure; },
    stdout: { write() { assert.fail('failure must not write successful output'); } },
    stderr: { write: value => { stderr += value; } },
  });
  assert.equal(code, 4);
  const output = JSON.parse(stderr);
  assert.equal(output.error, 'FetcharyBrowserError');
  assert.equal(output.message, 'browser navigation failed');
  assert.equal(output.phase, 'navigation');
  assert.equal(output.operation, 'Browser.setDownloadBehavior');
  assertNoSecrets(stderr);
});
