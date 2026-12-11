'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inspect } = require('node:util');
const { FetcharyBrowserError } = require('../src/errors');
const { sanitizeCookieError } = require('../src/capture/cookie-errors');

const targetReason = 'native browser capture does not support additional targets';
const secrets = ['AUTH_SECRET', 'COOKIE_SECRET', 'QUERY_SECRET', 'TARGET_ID_SECRET', 'RAW_STACK_SECRET'];

function rawBrowserError(fields = {}) {
  const error = new FetcharyBrowserError('failed https://user:AUTH_SECRET@private.example/?token=QUERY_SECRET', {
    url: 'https://private.example/?token=QUERY_SECRET',
    headers: { authorization: 'Bearer AUTH_SECRET', cookie: 'COOKIE_SECRET' },
    targetId: 'TARGET_ID_SECRET', phase: 'resource', ...fields,
  });
  error.stack = 'RAW_STACK_SECRET';
  return error;
}

function assertRedacted(error) {
  const output = inspect(error, { depth: 12, showHidden: true });
  for (const secret of secrets) assert.ok(!output.includes(secret), secret);
  for (const key of ['url', 'headers', 'targetId', 'browserContextId', 'openerId', 'subtype']) assert.equal(error[key], undefined, key);
}

test('authenticated errors preserve only allowlisted extra-target types and safe failure reason', () => {
  for (const targetType of ['page', 'tab', 'iframe', 'worker', 'service_worker', 'shared_worker', 'other']) {
    const raw = rawBrowserError({ cause: Object.assign(new Error(targetReason), {
      targetType, targetId: 'TARGET_ID_SECRET', url: 'https://private.example/?token=QUERY_SECRET',
      headers: { cookie: 'COOKIE_SECRET' },
    }) });
    const safe = sanitizeCookieError(raw);
    assert.ok(safe instanceof FetcharyBrowserError);
    assert.notEqual(safe, raw);
    assert.equal(safe.targetType, targetType);
    assert.equal(safe.phase, 'resource');
    assert.equal(safe.message, `authenticated browser capture failed: ${targetReason}`);
    assert.notEqual(safe.cause, raw.cause);
    assertRedacted(safe);
  }
});

test('unknown target types and arbitrary target metadata are stripped', () => {
  for (const targetType of ['browser', 'Worker', 'worker QUERY_SECRET', 'https://private.example/QUERY_SECRET',
    'AUTH_SECRET', '', 0, true, null, undefined, {}, ['worker'], new String('worker')]) {
    const safe = sanitizeCookieError(rawBrowserError({ targetType, browserContextId: 'TARGET_ID_SECRET',
      openerId: 'TARGET_ID_SECRET', subtype: 'QUERY_SECRET' }));
    assert.equal(safe.targetType, undefined);
    assertRedacted(safe);
  }
});

test('target types are recovered from the deepest inspected cause and not read beyond eight nodes', () => {
  const chain = Array.from({ length: 9 }, () => ({}));
  for (let index = 0; index < chain.length - 1; index++) chain[index].cause = chain[index + 1];
  chain[7].targetType = 'iframe';
  const safe = sanitizeCookieError(chain[0]);
  assert.equal(safe.targetType, 'iframe');
  delete chain[7].targetType;
  let outsideReads = 0;
  Object.defineProperty(chain[8], 'targetType', { get() { outsideReads++; return 'worker'; } });
  assert.equal(sanitizeCookieError(chain[0]).targetType, undefined);
  assert.equal(outsideReads, 0);
});

test('cyclic causes and throwing target-type getters retain a later valid type safely', () => {
  const raw = rawBrowserError();
  const unknown = {};
  Object.defineProperty(unknown, 'targetType', { get() { throw new Error('QUERY_SECRET'); } });
  unknown.cause = { targetType: 'service_worker', cause: raw };
  raw.cause = unknown;
  const safe = sanitizeCookieError(raw);
  assert.equal(safe.targetType, 'service_worker');
  assertRedacted(safe);
});

test('the first valid target type wins over later cause metadata', () => {
  const safe = sanitizeCookieError(rawBrowserError({ targetType: 'worker', cause: { targetType: 'iframe' } }));
  assert.equal(safe.targetType, 'worker');
  assertRedacted(safe);
});
