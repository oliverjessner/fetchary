'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: immediate } = require('node:timers/promises');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const api = require('../src');
const { createLinkedInCoordinator, operationKey, waitKey } = require('../src/capture/linkedin');
const { classifyLinkedInResponse, retryAfterMs } = require('../src/capture/linkedin-response');
const { createCaptureCache } = require('../src/capture/cache');

const url = 'https://www.linkedin.com/in/example';
const html = '<html><head><title>Example | LinkedIn</title></head><body><h3 class="top-card-layout__first-subline">1,234 followers</h3></body></html>';
const response = (status = 200, headers = {}, body = html) => ({ url, status, headers: new Headers(headers), body });
const page = body => new Response(body, { headers: { 'content-type': 'text/html' } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

// Every rate-limit test drives a monotonic clock and simulated responses. No
// LinkedIn traffic or real backoff sleeps are needed.
function controlled(overrides = {}) {
  let time = Date.now();
  const timers = new Set();
  const sleep = (ms, signal) => new Promise((resolve, reject) => {
    const timer = { at: time + ms, done() { timers.delete(timer); signal?.removeEventListener('abort', abort); resolve(); } };
    function abort() { timers.delete(timer); signal?.removeEventListener('abort', abort); reject(signal.reason); }
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort(); else timers.add(timer);
  });
  const coordinator = createLinkedInCoordinator({ now: () => time, sleep, random: () => 0 });
  coordinator.configure({ minIntervalMs: 10, windowMs: 100, requestsPerWindow: 100, backoffBaseMs: 20,
    backoffCapMs: 100, circuitThreshold: 10, circuitPauseMs: 100, maxElapsedMs: 10000, ...overrides });
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await immediate(); };
  async function advance(ms) {
    time += ms;
    for (const timer of [...timers]) if (timer.at <= time) timer.done();
    await flush();
  }
  async function drive(promise) {
    let done = false; let value; let error;
    promise.then(result => { value = result; done = true; }, reason => { error = reason; done = true; });
    for (let i = 0; !done && i < 1000; i++) {
      await flush();
      if (!done && timers.size) await advance(Math.max(0, Math.min(...[...timers].map(timer => timer.at)) - time));
    }
    assert.ok(done, 'controlled work must terminate');
    if (error) throw error;
    return value;
  }
  return { coordinator, sleep, flush, advance, drive, now: () => time,
    options: () => ({ mode: 'http', allowPrivateNetwork: true, profileRotation: 'off', [operationKey]: coordinator.createOperation() }) };
}

test('all jobs share concurrency, start spacing and the rolling request window', async () => {
  const clock = controlled({ concurrency: 2, requestsPerWindow: 2, windowMs: 50 });
  let active = 0; let maximum = 0;
  const starts = [];
  const work = Array.from({ length: 8 }, () => clock.coordinator.createOperation().request(url, undefined, async () => {
    starts.push(clock.now()); maximum = Math.max(maximum, ++active);
    await clock.sleep(25); active--; return response();
  }));
  await clock.drive(Promise.all(work));
  assert.equal(starts.length, 8); assert.equal(maximum, 2);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 10);
  for (const start of starts) assert.ok(starts.filter(value => value > start - 50 && value <= start).length <= 2);
  assert.equal(clock.coordinator.status().active, 0);
});

test('Retry-After supports seconds and HTTP dates without shortening server delays', async () => {
  const clock = controlled();
  assert.equal(retryAfterMs('60', clock.now()), 60000);
  assert.equal(retryAfterMs(new Date(clock.now() + 60000).toUTCString(), clock.now()), 60000 - clock.now() % 1000);
  for (const invalid of ['', '-1', '0.5', 'tomorrow', '2026', 'Infinity']) {
    if (invalid === '2026') assert.equal(retryAfterMs(invalid, clock.now()), 2026000);
    else assert.equal(retryAfterMs(invalid, clock.now()), null);
  }
  const operation = clock.coordinator.createOperation();
  let calls = 0;
  await assert.rejects(operation.request(url, undefined, async () => { calls++; return response(429, { 'retry-after': '60' }); }), error => {
    assert.equal(error.linkedin.state, 'rate_limited'); assert.equal(error.linkedin.retryAt, clock.now() + 60000); return true;
  });
  assert.equal(calls, 1);
  assert.equal(clock.coordinator.status().retryAt, clock.now() + 60000);
});

test('missing and invalid Retry-After use bounded exponential backoff and a single attempt budget', async () => {
  for (const header of [undefined, 'not-a-date', '-5']) {
    const clock = controlled(); const starts = [];
    const operation = clock.coordinator.createOperation();
    const work = operation.request(url, undefined, async () => {
      starts.push(clock.now()); return response(429, header ? { 'retry-after': header } : {});
    });
    await assert.rejects(clock.drive(work), error => error.linkedin.attempts === 3 && error.linkedin.requests === 3);
    assert.deepEqual(starts.map(value => value - starts[0]), [0, 10, 30]);
    assert.equal(operation.diagnostics().retries, 2);
  }
});

test('a shared 429 cooldown survives transport/profile/URL changes and permits one recovery probe', async () => {
  const clock = controlled({ concurrency: 3 });
  const starts = []; const probe = deferred(); let calls = 0;
  const send = async () => {
    starts.push(clock.now());
    if (++calls === 1) return response(429, { 'retry-after': '1' });
    if (calls === 2) await probe.promise;
    return response();
  };
  const first = clock.coordinator.createOperation().request(url, undefined, send);
  await clock.flush();
  const jobs = Array.from({ length: 4 }, (_, i) => clock.coordinator.createOperation()
    .request(i % 2 ? 'https://de.linkedin.com/company/example/?trk=other' : url + '/?trk=other', undefined, send));
  await clock.advance(999); assert.equal(calls, 1);
  await clock.advance(1); assert.equal(calls, 2);
  await clock.advance(200); assert.equal(calls, 2, 'only one probe can be active');
  probe.resolve(); await clock.drive(Promise.all([first, ...jobs]));
  assert.equal(calls, 6);
  for (let i = 2; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 10);
});

test('repeated restrictions open the circuit and configuration changes keep its cooldown', async () => {
  const clock = controlled({ circuitThreshold: 2, circuitPauseMs: 1000 }); let calls = 0;
  const work = clock.coordinator.createOperation().request(url, undefined, async () => response(++calls <= 2 ? 429 : 200));
  await clock.flush(); await clock.advance(10);
  assert.equal(calls, 2);
  const until = clock.coordinator.status().retryAt;
  clock.coordinator.configure({ minIntervalMs: 0 });
  assert.equal(clock.coordinator.status().retryAt, until);
  await clock.advance(999); assert.equal(calls, 2);
  await clock.advance(1); await work; assert.equal(calls, 3);
});

test('200 login and challenge documents, redirects, permissions and 999 remain different states', () => {
  const cases = [
    [response(200, {}, '<title>Sign in | LinkedIn</title><input type="password">'), 'login_required'],
    [response(200, {}, '<title>Security Verification</title><form action="/checkpoint/challenge"></form>'), 'challenge'],
    [response(302, { location: '/authwall?secret=hidden' }), 'login_required'],
    [response(302, { location: '/checkpoint/challenge' }), 'challenge'],
    [response(403, {}, 'Insufficient permission'), 'permission_denied'],
    [response(403), 'access_denied'], [response(999), 'access_denied'], [response(503), 'transient_error'],
    [response(200, {}, '<title>Oops! Something went wrong</title>'), 'unknown_response'],
  ];
  for (const [input, state] of cases) assert.equal(classifyLinkedInResponse(input).state, state);
  assert.equal(classifyLinkedInResponse(response(200, {}, html + '<form hidden><input type="password"></form><div hidden class="g-recaptcha"></div>')), null);
});

test('parallel URL aliases share a capture, return real followers, and then hit a fresh cache', async () => {
  const clock = controlled(); let requests = 0;
  const hold = deferred();
  const fetch = async () => { requests++; await hold.promise; return page(html); };
  const client = api.createExtractor({ ...clock.options(), fetch });
  const first = client.extractSocialInsights(url + '?trk=a');
  const second = client.extractSocialInsights(url + '/?trk=b#section');
  await clock.flush(); assert.equal(requests, 1); hold.resolve();
  const results = await clock.drive(Promise.all([first, second]));
  assert.deepEqual(results.map(value => value.followers), [1234, 1234]);
  assert.equal(results[0].requestedUrl, url + '?trk=a');
  assert.equal(results[1].requestedUrl, url + '/?trk=b#section');
  assert.equal(results[0].linkedin.state, 'extracted');
  const cached = await client.extractSocialInsights(url);
  assert.equal(cached.cache.hit, true); assert.ok(cached.cache.ageMs >= 0); assert.equal(requests, 1);
  assert.equal(client.getCacheStats().deduplicated, 1);
});

test('authenticated cache and deduplication separate cookie contents and relevant options', async () => {
  const clock = controlled({ minIntervalMs: 0 }); let requests = 0;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fetchary-linkedin-cookies-'));
  const cookieFile = path.join(dir, 'cookies.json');
  const write = value => fs.writeFile(cookieFile, JSON.stringify([{ name: 'li_at', value, domain: '.linkedin.com', path: '/', secure: true }]));
  try {
    await write('first');
    const client = api.createExtractor({ ...clock.options(), cookieFile, fetch: async () => { requests++; return page(html); } });
    const first = await client.extractSocialInsights(url);
    const cached = await client.extractSocialInsights(url);
    assert.equal(first.followers, 1234); assert.equal(cached.cache.hit, true); assert.equal(requests, 1);
    await write('second');
    assert.equal((await client.extractSocialInsights(url)).cache.hit, false); assert.equal(requests, 2);
    await client.extractSocialInsights(url, { headers: { 'accept-language': 'de' } }); assert.equal(requests, 3);
    await client.extractSocialInsights(url, { profile: 'desktop-1' }); assert.equal(requests, 4);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('cancelling one shared subscriber keeps the other alive; cancelling all aborts the flight', async () => {
  const cache = createCaptureCache(); const hold = deferred(); let signal; let loads = 0;
  const load = async shared => { signal = shared; loads++; await hold.promise; return { rawBody: Buffer.from('ok'), dismissedOverlays: [] }; };
  const a = new AbortController(); const b = new AbortController();
  const first = cache.captureShared('same', 1000, load, a.signal);
  const second = cache.captureShared('same', 1000, load, b.signal);
  await immediate(); a.abort(); await assert.rejects(first); assert.equal(signal.aborted, false);
  hold.resolve(); assert.equal((await second).rawBody.toString(), 'ok'); assert.equal(loads, 1);
  const c = new AbortController(); const never = cache.captureShared('other', 1000, async shared => {
    signal = shared; await new Promise((resolve, reject) => shared.addEventListener('abort', () => reject(shared.reason), { once: true }));
  }, c.signal);
  await immediate(); c.abort(); await assert.rejects(never); assert.equal(signal.aborted, true);
});

test('cancelling the first library caller does not cancel a shared authenticated capture', async () => {
  const clock = controlled({ minIntervalMs: 0 }); const hold = deferred(); let requests = 0;
  const client = api.createExtractor({ ...clock.options(), headers: { authorization: 'Bearer PRIVATE_VALUE' },
    fetch: async () => { requests++; await hold.promise; return page(html); } });
  const a = new AbortController(); const b = new AbortController();
  const first = client.extractSocialInsights(url, { signal: a.signal });
  const second = client.extractSocialInsights(url, { signal: b.signal });
  await clock.flush(); a.abort(); await assert.rejects(first);
  hold.resolve(); const result = await second;
  assert.equal(result.followers, 1234); assert.equal(result.cache.deduplicated, true); assert.equal(requests, 1);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_VALUE/);
});

test('terminal LinkedIn diagnostics survive cookie/header redaction and job normalization', async () => {
  const { sanitizeCookieError } = require('../src/capture/cookie-errors');
  const { normalizeJobError } = require('../src/jobs/errors');
  const { errorDiagnostics } = require('../cli/error-diagnostics');
  const error = new api.FetcharyFetchError('PRIVATE_MESSAGE', { status: 999, url: 'https://secret.test/PRIVATE_URL',
    linkedin: { state: 'access_denied', nextAction: 'PRIVATE_ACTION', reason: 'PRIVATE_REASON', status: 999,
      requests: 2, attempts: 1, retries: 0, retryAt: Date.now() + 60000, final: true, responses: { 302: 1, 999: 1 }, failureClasses: { access_denied: 1 } } });
  const safe = sanitizeCookieError(error);
  assert.equal(safe.linkedin.state, 'access_denied'); assert.equal(safe.linkedin.nextAction, 'check_access');
  assert.equal(safe.linkedin.requests, 2); assert.equal(normalizeJobError(safe).code, 'ACCESS_RESTRICTED');
  assert.equal(errorDiagnostics(safe).linkedin.status, 999);
  assert.doesNotMatch(JSON.stringify({ safe, job: normalizeJobError(safe), cli: errorDiagnostics(safe) }), /PRIVATE/);
});

test('a shared-capture subscriber retains its own total deadline', async () => {
  const lane = createLinkedInCoordinator(); lane.configure({ minIntervalMs: 0 });
  const hold = deferred(); let requests = 0;
  const client = api.createExtractor({ mode: 'http', allowPrivateNetwork: true, profileRotation: 'off',
    [operationKey]: lane.createOperation(), fetch: async () => { requests++; await hold.promise; return page(html); } });
  const first = client.extractText(url);
  await immediate();
  lane.configure({ maxElapsedMs: 25 });
  const second = client.extractText(url, { [operationKey]: lane.createOperation() });
  // Keep the process live while the intentionally unref'ed AbortSignal timer runs.
  const keepAlive = setTimeout(() => {}, 1000);
  try { await assert.rejects(second, error => error.linkedin.state === 'deadline_exceeded' && error.linkedin.requests === 0); }
  finally { clearTimeout(keepAlive); hold.resolve(); }
  assert.match((await first).data, /1,234 followers/); assert.equal(requests, 1);
});

test('analysis sections spend one attempt for their shared browser fallback', async () => {
  const lane = createLinkedInCoordinator(); lane.configure({ minIntervalMs: 0, maxAttempts: 2 });
  const operation = lane.createOperation(); let launches = 0;
  const report = await api.analyse(url, { mode: 'auto', allowPrivateNetwork: true, profileRotation: 'off',
    cacheTtlMs: 0, waitAfterLoad: 0, [operationKey]: operation,
    fetch: async target => target === url ? page('<main id="app"></main><script src="/app.js"></script>') : new Response('', { status: 404 }),
    launchBrowser: async () => {
      launches++;
      return { newPage: async () => ({ setRequestInterception: async () => {}, on() {}, goto: async () => {},
        content: async () => '<html><head><title>Rendered profile</title></head><body>Profile content</body></html>',
        url: () => url, close: async () => {} }), close: async () => {} };
    },
  });
  assert.equal(launches, 1); assert.equal(operation.diagnostics().attempts, 2);
  assert.equal(report.results.metadata.data.title, 'Rendered profile');
  assert.ok(Object.values(report.errors).every(error => !error.message.includes('retry_budget')));
});

test('login and error pages are not successful cached payloads or automatic browser fallbacks', async () => {
  const clock = controlled({ minIntervalMs: 0 }); let requests = 0;
  const client = api.createExtractor({ ...clock.options(), mode: 'auto', fetch: async () => { requests++; return page('<title>Sign in | LinkedIn</title><input type="password">'); },
    launchBrowser: async () => assert.fail('authentication cannot be repaired by fallback') });
  for (let i = 0; i < 2; i++) {
    const result = await client.extractSocialInsights(url);
    assert.equal(result.linkedin.state, 'login_required'); assert.equal(result.data.status, 'login_required'); assert.equal(result.cache.hit, false);
  }
  assert.equal(requests, 2); assert.equal(client.getCacheStats().entries, 0);
});

test('redirects and HTTP retries consume the same operation request budget', async () => {
  const clock = controlled({ maxRequests: 2, minIntervalMs: 0 }); let requests = 0;
  const result = await api.extractSocialInsights(url, { ...clock.options(), fetch: async () => {
    requests++; return new Response(null, { status: 302, headers: { location: url + '?page=' + requests } });
  } });
  assert.equal(requests, 2); assert.equal(result.linkedin.state, 'request_budget');
  assert.equal(result.linkedin.requests, 2); assert.equal(result.followers, null);
});

test('LinkedIn waits release the job slot so another platform can finish', async () => {
  api.configureLinkedIn({ minIntervalMs: 0, backoffBaseMs: 0, circuitThreshold: 10, maxElapsedMs: 10000 });
  const calls = [];
  const client = api.createExtractor({ mode: 'http', allowPrivateNetwork: true, profileRotation: 'off', fetch: async target => {
    calls.push(target);
    if (target === url && calls.filter(value => value === url).length === 1) return new Response('', { status: 429, headers: { 'retry-after': '1' } });
    return page(target === url ? html : '<title>Another platform</title>');
  } });
  const job = client.createJob({ tasks: [{ url, extract: ['social-insights'] }, { url: 'https://example.test/', extract: ['metadata'] }], concurrency: 1 });
  const waiting = deferred(); const other = deferred();
  job.on('taskWaiting', event => waiting.resolve(event));
  job.on('result', event => { if (event.data.extractionType === 'metadata') other.resolve(); });
  const completed = job.start();
  const event = await waiting.promise;
  assert.equal(event.data.waiting.state, 'waiting'); assert.ok(event.data.waiting.retryAt > Date.now());
  await other.promise; assert.equal(calls.filter(value => value === url).length, 1);
  const summary = await completed; assert.equal(summary.completed, 2); assert.equal(summary.failed, 0);
});

test('one policy is shared across independent extractors and exposes no access data', () => {
  const before = api.getLinkedInStatus();
  const updated = api.configureLinkedIn({ minIntervalMs: 25 });
  assert.equal(api.getLinkedInStatus().policy.minIntervalMs, 25);
  assert.equal(updated.minIntervalMs, 25); assert.equal(before.scope, 'linkedin-web');
  for (const invalid of [{ concurrency: 0 }, { maxAttempts: 100 }, { unknown: 1 }, { minIntervalMs: NaN }]) assert.throws(() => api.configureLinkedIn(invalid), api.FetcharyValidationError);
  assert.doesNotMatch(JSON.stringify(api.getLinkedInStatus()), /li_at|session|cookie|authorization|example/);
});
