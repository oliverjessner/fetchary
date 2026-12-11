'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { errorDiagnostics } = require('../cli/error-diagnostics');
const { sanitizeCookieError } = require('../src/capture/cookie-errors');
const { FetcharyBrowserError } = require('../src/errors');

test('verbose diagnostics retain safe phase, status and stable transport code', () => {
  const error = new FetcharyBrowserError('browser navigation failed for https://example.test/?token=PRIVATE', {
    phase: 'navigation', status: 403, cause: Object.assign(new Error('PRIVATE cookie=secret'), { code: 'ECONNRESET' }),
  });
  assert.deepEqual(errorDiagnostics(error), { phase: 'navigation', status: 403, code: 'ECONNRESET' });
});

test('verbose diagnostics expose only exact internal reasons', () => {
  const reason = new Error('native browser capture does not support additional targets');
  const error = new FetcharyBrowserError('browser navigation failed for https://example.test/PRIVATE', {
    phase: 'navigation', cause: reason,
  });
  assert.deepEqual(errorDiagnostics(error), { phase: 'navigation', reason: reason.message });
  assert.deepEqual(errorDiagnostics(new Error(reason.message + ': PRIVATE')), {});
  assert.deepEqual(errorDiagnostics({ phase: 'PRIVATE', status: '403', code: 'PRIVATE', reason: 'PRIVATE' }), {});
  assert.deepEqual(errorDiagnostics({ status: 999 }), { status: 999 });
});

test('verbose Chromium diagnostics discard URLs and arbitrary token-shaped secrets', () => {
  const error = new Error('net::ERR_TUNNEL_CONNECTION_FAILED at https://user:password@example.test/?token=PRIVATE');
  assert.deepEqual(errorDiagnostics(error), { reason: 'net::ERR_TUNNEL_CONNECTION_FAILED' });
  for (const message of ['net::ERR_PRIVATE_API_KEY at https://example.test',
    'https://example.test/?token=net::ERR_CONNECTION_REFUSED', 'net::ERR_CONNECTION_REFUSED_PRIVATE']) {
    assert.deepEqual(errorDiagnostics(new Error(message)), {});
  }
});

test('verbose protocol diagnostics retain a known operation without its description', () => {
  const error = new Error('Protocol error (Target.setAutoAttach): PRIVATE headers={Cookie: secret} https://example.test/?token=PRIVATE');
  assert.deepEqual(errorDiagnostics(error), { reason: 'protocol_error', operation: 'Target.setAutoAttach' });
  assert.deepEqual(errorDiagnostics(new Error('Protocol error (PrivateSecret.Value): PRIVATE')), { reason: 'protocol_error' });
  assert.deepEqual(errorDiagnostics(new Error('Protocol error (Target.setAutoAttach?token=PRIVATE): PRIVATE')), {});
  assert.deepEqual(errorDiagnostics(new Error('prefix Protocol error (Target.setAutoAttach): PRIVATE')), {});
});

test('verbose target diagnostics retain only known target kinds without identifiers or URLs', () => {
  for (const targetType of ['page', 'tab', 'iframe', 'worker', 'service_worker', 'shared_worker', 'other']) {
    const cause = Object.assign(new Error('native browser capture does not support additional targets'), {
      targetType, targetId: 'PRIVATE_TARGET_ID', url: 'https://example.test/?token=PRIVATE',
    });
    const error = new FetcharyBrowserError('native browser resource failed', { phase: 'resource', cause });
    assert.deepEqual(errorDiagnostics(error), { phase: 'resource',
      reason: 'native browser capture does not support additional targets', targetType });
  }
  for (const targetType of ['PRIVATE_TARGET_TYPE', 'worker?token=PRIVATE', 'browser', null, {}]) {
    assert.deepEqual(errorDiagnostics({ targetType, targetId: 'PRIVATE_TARGET_ID' }), {});
  }
});

test('verbose diagnostics prefer an actionable deeper reason and recognize timeout types', () => {
  const timeout = Object.assign(new Error('waiting for PRIVATE selector https://example.test/?token=PRIVATE'), { name: 'TimeoutError' });
  const error = Object.assign(new Error('native browser resource failed'), { phase: 'resource', cause: timeout });
  assert.deepEqual(errorDiagnostics(error), { phase: 'resource', reason: 'browser_timeout' });
  assert.deepEqual(errorDiagnostics(Object.assign(new Error('PRIVATE'), { name: 'AbortError' })), { reason: 'extraction aborted' });
});

test('verbose diagnostics cannot recover raw errors discarded by cookie sanitization', () => {
  const original = new FetcharyBrowserError('PRIVATE', { phase: 'navigation', cause:
    new Error('Protocol error (Target.setAutoAttach): PRIVATE https://example.test/?cookie=PRIVATE') });
  const safe = sanitizeCookieError(original);
  Object.defineProperty(safe, 'originalError', { get() { throw new Error('must never access original errors'); } });
  assert.deepEqual(errorDiagnostics(safe), { phase: 'navigation' });
  const allowed = sanitizeCookieError(new FetcharyBrowserError('PRIVATE', { phase: 'resource', cause:
    Object.assign(new Error('response exceeds maxResponseBytes'), { code: 'ECONNRESET' }) }));
  assert.deepEqual(errorDiagnostics(allowed), { phase: 'resource', code: 'ECONNRESET', reason: 'response exceeds maxResponseBytes' });
});

test('verbose diagnostics handle causal cycles and stop after eight errors', () => {
  const first = Object.assign(new Error('PRIVATE'), { phase: 'navigation' });
  const second = Object.assign(new Error('browser request metadata budget exceeded'), { cause: first, targetType: 'iframe' });
  first.cause = second;
  assert.deepEqual(errorDiagnostics(first), { phase: 'navigation', reason: 'browser request metadata budget exceeded', targetType: 'iframe' });
  let deep = Object.assign(new Error('response exceeds maxResponseBytes'), { status: 503, code: 'ECONNRESET', targetType: 'worker' });
  for (let index = 0; index < 8; index++) deep = new Error('PRIVATE', { cause: deep });
  assert.deepEqual(errorDiagnostics(deep), {});
});

test('verbose diagnostics tolerate throwing getters and never inspect stacks or payloads', () => {
  const error = {};
  for (const key of ['phase', 'status', 'code', 'targetType', 'name', 'message', 'cause']) Object.defineProperty(error, key, {
    get() { throw new Error('PRIVATE'); },
  });
  assert.deepEqual(errorDiagnostics(error), {});
  const guarded = { phase: 'snapshot', cause: new Error('invalid rendered HTML snapshot') };
  for (const key of ['stack', 'url', 'headers', 'body', 'originalError', 'error', 'toString']) Object.defineProperty(guarded, key, {
    get() { assert.fail('must not inspect ' + key); },
  });
  assert.deepEqual(errorDiagnostics(guarded), { phase: 'snapshot', reason: 'invalid rendered HTML snapshot' });
  const revoked = Proxy.revocable({}, {}); revoked.revoke();
  assert.deepEqual(errorDiagnostics(revoked.proxy), {});
  assert.deepEqual(errorDiagnostics(null), {});
  assert.deepEqual(errorDiagnostics('PRIVATE'), {});
});
