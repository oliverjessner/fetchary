'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inspect } = require('node:util');
const api = require('../src');
const { sanitizeCookieError } = require('../src/capture/cookie-errors');
const { saveSession } = require('../src/auth/sessions');

const secrets = ['SYNTHETIC_COOKIE_VALUE', 'SYNTHETIC_AUTH_VALUE', 'SYNTHETIC_QUERY_TOKEN',
  'SYNTHETIC_RESPONSE_BODY', 'SYNTHETIC_RAW_STACK', 'SYNTHETIC_ABORT_REASON'];
const origin = 'https://www.session.example.test';
const start = `${origin}/profile/start?access_token=SYNTHETIC_QUERY_TOKEN`;
const finish = `${origin}/profile/end?access_token=SYNTHETIC_QUERY_TOKEN`;
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

function redacted(error) {
  const output = inspect(error, { depth: 12, showHidden: true });
  for (const secret of secrets) assert.ok(!output.includes(secret), secret);
  assert.ok(!output.includes(start)); assert.ok(!output.includes(finish));
  for (const key of ['url', 'headers', 'body', 'request', 'response']) assert.equal(error[key], undefined, key);
  assert.notEqual(error.stack, 'SYNTHETIC_RAW_STACK');
}

function rawError(Type = api.FetcharyFetchError, fields = {}) {
  const error = new Type(`failed ${start}: Cookie: SYNTHETIC_COOKIE_VALUE; Authorization: Bearer SYNTHETIC_AUTH_VALUE`, {
    url: start, headers: { cookie: 'SYNTHETIC_COOKIE_VALUE', authorization: 'Bearer SYNTHETIC_AUTH_VALUE' },
    body: 'SYNTHETIC_RESPONSE_BODY', ...fields,
  });
  error.stack = 'SYNTHETIC_RAW_STACK';
  return error;
}

async function fixture(t) {
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetchary-cookie-status-'));
  fs.chmodSync(sessionDir, 0o700);
  t.after(() => fs.rmSync(sessionDir, { recursive: true, force: true }));
  const session = 'synthetic';
  await saveSession(session, { version: 1, origin, savedAt: '2026-12-01T12:00:00.000Z', cookies: [
    { name: 'session', value: 'SYNTHETIC_COOKIE_VALUE', domain: 'www.session.example.test', hostOnly: true,
      path: '/', secure: true, httpOnly: true, expires: -1 },
  ] }, { sessionDir });
  const file = path.join(sessionDir, `${session}.json`);
  fs.utimesSync(file, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
  const before = { bytes: fs.readFileSync(file), stat: fs.statSync(file, { bigint: true }) };
  return { options: { session, sessionDir, mode: 'http', profileRotation: 'off', lookup: publicLookup, cacheTtlMs: 0 }, unchanged() {
    const after = fs.statSync(file, { bigint: true });
    assert.deepEqual(fs.readFileSync(file), before.bytes);
    assert.equal(after.mtimeNs, before.stat.mtimeNs);
    assert.equal(after.mode, before.stat.mode);
    assert.deepEqual(fs.readdirSync(sessionDir), [`${session}.json`]);
  } };
}

test('authenticated error sanitization preserves standard HTTP statuses and exactly the additional status 999', () => {
  for (const status of [100, 200, 401, 403, 429, 599, 999]) {
    const original = rawError(api.FetcharyFetchError, { status });
    const safe = sanitizeCookieError(original);
    assert.ok(safe instanceof api.FetcharyFetchError);
    assert.notEqual(safe, original);
    assert.equal(safe.status, status);
    assert.equal(safe.message, `authenticated request failed (HTTP ${status})`);
    assert.equal(safe.cause, undefined);
    redacted(safe);
  }
});

test('authenticated nested browser errors retain status 999 and only allowlisted phase and code data', () => {
  const original = rawError(api.FetcharyBrowserError, { phase: 'resource', cause: rawError(api.FetcharyFetchError, {
    cause: Object.assign(new Error('SYNTHETIC_RESPONSE_BODY'), { status: 999, code: 'ECONNRESET',
      url: finish, authorization: 'Bearer SYNTHETIC_AUTH_VALUE' }),
  }) });
  const safe = sanitizeCookieError(original);
  assert.ok(safe instanceof api.FetcharyBrowserError);
  assert.equal(safe.status, 999);
  assert.equal(safe.phase, 'resource');
  assert.equal(safe.code, 'ECONNRESET');
  assert.equal(safe.cause.message, 'request failed');
  assert.equal(safe.cause.code, 'ECONNRESET');
  assert.equal(safe.cause.cause, undefined);
  redacted(safe);
});

test('authenticated status validation rejects arbitrary nonstandard values and can still recover a nested 999', () => {
  for (const status of [99, 600, 700, 998, 1000, -1, 999.5, Infinity, NaN, '999', null, {}, [], true]) {
    const safe = sanitizeCookieError(rawError(api.FetcharyFetchError, { status }));
    assert.equal(safe.status, undefined, String(status));
    redacted(safe);
  }
  const safe = sanitizeCookieError(rawError(api.FetcharyFetchError, { status: 700, cause: { status: 999 } }));
  assert.equal(safe.status, 999);
  redacted(safe);
});

test('authenticated cause traversal terminates cycles and limits status inspection to eight nodes', () => {
  const cycle = rawError(); const nested = { status: 999, cause: cycle };
  cycle.cause = nested;
  const safeCycle = sanitizeCookieError(cycle);
  assert.equal(safeCycle.status, 999);
  redacted(safeCycle);

  const chain = Array.from({ length: 9 }, () => ({}));
  for (let index = 0; index < chain.length - 1; index++) chain[index].cause = chain[index + 1];
  chain[7].status = 999;
  assert.equal(sanitizeCookieError(chain[0]).status, 999);
  delete chain[7].status;
  let outsideReads = 0;
  Object.defineProperty(chain[8], 'status', { get() { outsideReads++; return 999; } });
  assert.equal(sanitizeCookieError(chain[0]).status, undefined);
  assert.equal(outsideReads, 0);
});

test('authenticated error getters may throw without exposing raw metadata or preventing a valid nested status', () => {
  const original = rawError();
  const nested = { status: 999 };
  for (const key of ['message', 'status', 'phase', 'code', 'name']) Object.defineProperty(original, key, {
    configurable: true, get() { throw new Error('SYNTHETIC_RESPONSE_BODY'); },
  });
  Object.defineProperty(original, 'cause', { get: () => nested });
  const safe = sanitizeCookieError(original);
  assert.equal(safe.status, 999);
  redacted(safe);
  const throwingCause = rawError();
  Object.defineProperty(throwingCause, 'cause', { get() { throw new Error('SYNTHETIC_COOKIE_VALUE'); } });
  assert.doesNotThrow(() => redacted(sanitizeCookieError(throwingCause)));
});

test('authenticated timeout and cancellation reasons remain safe alongside preserved HTTP status', () => {
  for (const [name, reason] of [['TimeoutError', 'request timed out'], ['AbortError', 'extraction aborted']]) {
    const original = rawError(api.FetcharyFetchError, { status: 999,
      cause: Object.assign(new Error('SYNTHETIC_ABORT_REASON'), { name }),
    });
    const safe = sanitizeCookieError(original);
    assert.equal(safe.status, 999);
    assert.equal(safe.message, `authenticated request failed: ${reason}`);
    assert.equal(safe.cause.message, reason);
    redacted(safe);
  }
});

test('saved-session extractPosts preserves status 999 after a synthetic 302 without modifying the session', async t => {
  const saved = await fixture(t);
  for (const mode of ['http', 'auto']) {
    const requests = [];
    await assert.rejects(api.extractPosts(start, { ...saved.options, mode,
      headers: { authorization: 'Bearer SYNTHETIC_AUTH_VALUE' },
      launchBrowser: async () => assert.fail('an HTTP failure must not trigger browser fallback'),
      fetch: async (target, options) => {
        requests.push(target);
        if (target === start) {
          assert.equal(options.headers.cookie, 'session=SYNTHETIC_COOKIE_VALUE');
          return new Response(null, { status: 302, headers: { location: finish,
            'set-cookie': 'session=REPLACED_SYNTHETIC_COOKIE; Path=/; Secure; HttpOnly' } });
        }
        assert.equal(target, finish);
        assert.equal(options.headers.cookie, 'session=REPLACED_SYNTHETIC_COOKIE');
        // Native Response constructors reject status 999; the custom transport
        // contract supports a response-like object for this synthetic server status.
        return { status: 999, url: target, headers: new Headers({ 'content-type': 'text/html' }), body: null,
          arrayBuffer: async () => assert.fail('HTTP 999 response bodies must not be read') };
      },
    }), error => {
      assert.ok(error instanceof api.FetcharyFetchError);
      assert.equal(error.status, 999);
      redacted(error);
      return true;
    });
    assert.deepEqual(requests, [start, finish]);
    saved.unchanged();
  }
});

test('saved-session post extraction preserves timeout and cancellation semantics without rewriting the session', async t => {
  const saved = await fixture(t);
  await assert.rejects(api.extractPosts(start, { ...saved.options, timeout: 50,
    fetch: async (_target, { signal }) => new Promise((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  }), error => {
    assert.ok(error instanceof api.FetcharyFetchError);
    assert.match(error.message, /request timed out/);
    redacted(error);
    return true;
  });
  saved.unchanged();
  const controller = new AbortController();
  await assert.rejects(api.extractPosts(start, { ...saved.options, signal: controller.signal,
    fetch: async (_target, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      queueMicrotask(() => controller.abort(new Error('SYNTHETIC_ABORT_REASON')));
    }),
  }), error => {
    assert.ok(error instanceof api.FetcharyFetchError);
    assert.match(error.message, /extraction aborted/);
    redacted(error);
    return true;
  });
  saved.unchanged();
});
