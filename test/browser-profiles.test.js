'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { parseHTML } = require('linkedom');
const { applyBrowserProfile } = require('../src/profiles/browser');
const { BrowserCapture } = require('../src/capture/browser');

const profile = Object.freeze({ id: 'test-mobile', viewport: Object.freeze({ width: 390, height: 844 }),
  deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'de-AT', timezone: 'Europe/Vienna',
  colorScheme: 'dark', reducedMotion: 'reduce' });
const basic = { url: 'https://example.test/', timeout: 5000, waitAfterLoadMs: 0,
  maxResponseBytes: 1024 * 1024, allowPrivateNetwork: true, consent: 'off', userAgent: 'fetchary/profile-test' };

test('profile settings use supported Puppeteer APIs before navigation without mutating the profile', async () => {
  const calls = [];
  const page = {};
  for (const method of ['setUserAgent', 'setViewport', 'emulateLocale', 'emulateTimezone', 'emulateMediaFeatures']) {
    page[method] = async value => calls.push([method, value]);
  }
  await applyBrowserProfile(page, { userAgent: 'Caller-Agent', resolvedProfile: profile }, new AbortController().signal);
  assert.deepEqual(calls, [
    ['setUserAgent', 'Caller-Agent'],
    ['setViewport', { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true }],
    ['emulateLocale', 'de-AT'], ['emulateTimezone', 'Europe/Vienna'],
    ['emulateMediaFeatures', [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' }]],
  ]);
  assert.deepEqual(profile.viewport, { width: 390, height: 844 });
  calls.length = 0;
  await applyBrowserProfile(page, { userAgent: 'fetchary/2.0', resolvedProfile: { id: 'fetchary-native' } }, new AbortController().signal);
  assert.deepEqual(calls, [['setUserAgent', 'fetchary/2.0']]);
});

test('device-only custom settings retain the browser default viewport', async () => {
  let applied;
  await applyBrowserProfile({ viewport: () => ({ width: 1000, height: 700 }), setViewport: async value => { applied = value; } },
    { resolvedProfile: { deviceScaleFactor: 2, hasTouch: true } }, new AbortController().signal);
  assert.deepEqual(applied, { width: 1000, height: 700, deviceScaleFactor: 2, hasTouch: true });
});

function mockBrowser({ fail, pendingContext, pendingNavigation } = {}) {
  const state = { launches: 0, contexts: 0, contextCloses: 0, pageCloses: 0, browserCloses: 0, navigation: 0 };
  state.context = () => {
    state.contexts++;
    return { close: async () => { state.contextCloses++; }, newPage: async () => ({
      setUserAgent: async () => {}, setViewport: async () => { if (fail === 'settings') throw new Error('bad viewport'); },
      goto: async () => { state.navigation++; await pendingNavigation?.(state.navigation); if (fail === 'navigation') throw new Error('navigation failed'); },
      url: () => basic.url, content: async () => '<p>Rendered</p>', close: async () => { state.pageCloses++; },
    }) };
  };
  state.launch = async () => {
    state.launches++;
    return { newPage: async () => assert.fail('default browser context must not be used'),
      createBrowserContext: pendingContext || (async () => state.context()), close: async () => { state.browserCloses++; } };
  };
  return state;
}

test('captures reuse a process with isolated contexts and reliably close failed captures', async t => {
  for (const fail of [undefined, 'settings', 'navigation']) await t.test(String(fail || 'success'), async () => {
    const state = mockBrowser({ fail });
    const capture = new BrowserCapture({ launch: state.launch, getVendors: () => [] });
    try {
      const run = () => capture.capture({ ...basic, resolvedProfile: profile });
      if (fail) await assert.rejects(run());
      else await Promise.all([run(), run()]);
      assert.equal(state.launches, 1);
      assert.equal(state.contextCloses, fail ? 1 : 2);
      assert.equal(state.pageCloses, fail ? 1 : 2);
      assert.equal(state.navigation, fail === 'settings' ? 0 : fail ? 1 : 2);
    } finally { await capture.close(); }
    assert.equal(state.browserCloses, 1);
  });
});

test('browser-wide language settings use separate browser processes', async () => {
  const state = mockBrowser();
  const capture = new BrowserCapture({ launch: state.launch, getVendors: () => [] });
  try {
    await capture.capture({ ...basic, browserLanguage: 'en-US', resolvedProfile: profile });
    await capture.capture({ ...basic, browserLanguage: 'de-AT', resolvedProfile: profile });
    await capture.capture({ ...basic, browserLanguage: 'en-US', resolvedProfile: profile });
    assert.equal(state.launches, 2);
    assert.equal(state.contextCloses, 3);
  } finally { await capture.close(); }
  assert.equal(state.browserCloses, 2);
});

test('completed captures keep the pooled browser alive until its owner closes it', async () => {
  const state = mockBrowser(); let processClosed = false; let launchSignal;
  const capture = new BrowserCapture({ getVendors: () => [], launch: async options => {
    launchSignal = options.signal;
    // @puppeteer/browsers retains this listener for the process lifetime.
    launchSignal.addEventListener('abort', () => { processClosed = true; }, { once: true });
    const browser = await state.launch(); const create = browser.createBrowserContext;
    browser.createBrowserContext = () => { if (processClosed) throw new Error('Connection closed'); return create(); };
    return browser;
  } });
  try {
    for (let i = 0; i < 3; i++) await capture.capture(basic);
    assert.equal(state.launches, 1); assert.equal(state.contextCloses, 3);
    assert.equal(processClosed, false); assert.equal(launchSignal.aborted, false);
  } finally { await capture.close(); }
  assert.equal(launchSignal.aborted, true); assert.equal(state.browserCloses, 1);
});

test('cancelling one capture does not kill a shared browser or another capture', async () => {
  let started; let continueOther; let launchSignal;
  const navigationStarted = new Promise(resolve => { started = resolve; });
  const otherNavigation = new Promise(resolve => { continueOther = resolve; });
  const state = mockBrowser({ pendingNavigation: async count => { if (count === 1) started(); else await otherNavigation; } });
  const capture = new BrowserCapture({ getVendors: () => [], launch: async options => {
    launchSignal = options.signal;
    return state.launch();
  } });
  const controller = new AbortController();
  try {
    const first = capture.capture({ ...basic, signal: controller.signal, waitAfterLoadMs: 10000 });
    const cancelled = assert.rejects(first);
    await navigationStarted;
    const other = capture.capture(basic);
    controller.abort(); await cancelled;
    assert.equal(launchSignal.aborted, false);
    continueOther(); await other;
    assert.equal(state.launches, 1); assert.equal(state.contextCloses, 2);
    assert.equal(launchSignal.aborted, false);
  } finally { continueOther(); await capture.close(); }
});

test('closing a pool cancels a pending launch and closes a late custom browser', async () => {
  let started; let deliver; let launchSignal;
  const launching = new Promise(resolve => { started = resolve; });
  const pending = new Promise(resolve => { deliver = resolve; });
  const state = mockBrowser();
  const capture = new BrowserCapture({ getVendors: () => [], launch: async options => {
    launchSignal = options.signal; started(); return pending;
  } });
  const controller = new AbortController();
  const result = assert.rejects(capture.capture({ ...basic, signal: controller.signal }));
  await launching; controller.abort(); await result;
  await capture.close(); assert.equal(launchSignal.aborted, true);
  deliver(await state.launch()); await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.browserCloses, 1);
});

test('custom launchers without context support use dedicated processes for concurrent captures', async () => {
  let launches = 0;
  let closes = 0;
  const capture = new BrowserCapture({ getVendors: () => [], launch: async () => {
    launches++;
    return { newPage: async () => ({ goto: async () => {}, content: async () => '<p>Rendered</p>',
      url: () => basic.url, close: async () => {} }), close: async () => { closes++; } };
  } });
  try {
    await Promise.all([capture.capture({ ...basic, resolvedProfile: profile }), capture.capture({ ...basic, resolvedProfile: profile })]);
    assert.equal(launches, 2);
    assert.equal(closes, 2);
  } finally { await capture.close(); }
  assert.equal(closes, 2);
});

test('aborted captures close browser contexts that arrive after cancellation', async () => {
  const controller = new AbortController();
  let deliverContext;
  let contextStarted;
  const started = new Promise(resolve => { contextStarted = resolve; });
  const state = mockBrowser({ pendingContext: () => { contextStarted(); return new Promise(resolve => { deliverContext = resolve; }); } });
  const capture = new BrowserCapture({ launch: state.launch, getVendors: () => [] });
  const pending = assert.rejects(capture.capture({ ...basic, signal: controller.signal, resolvedProfile: profile }));
  await started;
  controller.abort();
  await pending;
  deliverContext(state.context());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.contextCloses, 1);
  await capture.close();
  assert.equal(state.browserCloses, 1);
});

test('real Chromium applies mobile, locale, timezone and media settings and isolates stored state', async t => {
  const requests = [];
  const resourceRequests = [];
  const resources = http.createServer((request, response) => {
    resourceRequests.push(request.headers);
    response.setHeader('content-type', 'image/svg+xml');
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
  });
  await new Promise(resolve => resources.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => resources.close(resolve)));
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, headers: request.headers });
    response.setHeader('content-type', 'text/html');
    response.end(`<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><script>
      const observed = { width: innerWidth, ratio: devicePixelRatio, touch: navigator.maxTouchPoints,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        locale: Intl.NumberFormat().resolvedOptions().locale,
        userAgent: navigator.userAgent, dark: matchMedia('(prefers-color-scheme: dark)').matches,
        motion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        cookie: document.cookie, local: localStorage.getItem('previous'), session: sessionStorage.getItem('previous') };
      document.body.dataset.observed = JSON.stringify(observed);
      document.cookie = 'previous=secret'; localStorage.setItem('previous', 'secret'); sessionStorage.setItem('previous', 'secret');
    </script><img src="http://127.0.0.1:${resources.address().port}/pixel.svg"></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const capture = new BrowserCapture();
  t.after(() => capture.close());
  const options = { ...basic, url: `http://127.0.0.1:${server.address().port}/`, timeout: 15000,
    resolvedProfile: profile, browserLanguage: profile.locale, headers: { 'Accept-Language': 'de-AT,de;q=0.9', 'X-Private': 'private-value' },
    scopedHeaderNames: ['x-private'], headerOrigin: `http://127.0.0.1:${server.address().port}` };
  for (let index = 0; index < 2; index++) {
    const result = await capture.capture(options);
    const observed = JSON.parse(parseHTML(result.renderedHtml).document.body.dataset.observed);
    assert.equal(observed.width, 390);
    assert.equal(observed.ratio, 3);
    assert.ok(observed.touch > 0);
    assert.equal(observed.timezone, 'Europe/Vienna');
    assert.equal(observed.locale, 'de-AT');
    assert.equal(observed.userAgent, 'fetchary/profile-test');
    assert.equal(observed.dark, true);
    assert.equal(observed.motion, true);
    assert.equal(observed.cookie, '');
    assert.equal(observed.local, null);
    assert.equal(observed.session, null);
  }
  assert.ok(requests.length >= 2);
  assert.ok(requests.every(request => request.headers['accept-language'] === 'de-AT,de;q=0.9'));
  assert.equal(resourceRequests.length, 2);
  assert.ok(resourceRequests.every(headers => headers['accept-language'] === 'de-AT,de;q=0.9' && !headers['x-private']));
});

test('public API keeps the selected profile across real auto fallback and browser analysis cache hits', async t => {
  const api = require('../src');
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, userAgent: request.headers['user-agent'] });
    if (request.url === '/icon.svg') {
      response.setHeader('content-type', 'image/svg+xml');
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"></svg>');
    } else if (request.url === '/page') {
      response.setHeader('content-type', 'text/html');
      response.end(`<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Profile test</title><link rel="icon" href="/icon.svg"></head>
        <body><div id="app"></div><script>document.getElementById('app').textContent = innerWidth + '@' + devicePixelRatio;</script></body></html>`);
    } else { response.writeHead(404); response.end('Missing'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/page`;
  const options = { mode: 'auto', allowPrivateNetwork: true, timeout: 15000, waitAfterLoad: 0, cacheTtlMs: 0 };
  const client = api.createExtractor({ ...options, profiles: ['mobile-1', 'desktop-1'] });
  const mobile = await client.extractText(url);
  const desktop = await client.extractText(url);
  assert.equal(mobile.captureMode, 'browser');
  assert.equal(mobile.profile.id, 'mobile-1');
  assert.equal(mobile.profile.rotation, 'round-robin');
  assert.match(mobile.content, /390@3/);
  assert.equal(desktop.captureMode, 'browser');
  assert.equal(desktop.profile.id, 'desktop-1');
  assert.match(desktop.content, /1920@1/);
  const primary = requests.filter(request => request.url === '/page');
  assert.equal(primary.length, 4);
  assert.equal(primary[0].userAgent, primary[1].userAgent);
  assert.equal(primary[2].userAgent, primary[3].userAgent);
  assert.match(primary[0].userAgent, / Mobile /);
  assert.doesNotMatch(primary[2].userAgent, / Mobile /);

  const analysisClient = api.createExtractor({ ...options, mode: 'browser', cacheTtlMs: 45000, profile: 'mobile-1' });
  const first = await analysisClient.analyse(url);
  const second = await analysisClient.analyse(url);
  assert.equal(first.cache.hit, false);
  assert.equal(second.cache.hit, true);
  assert.equal(second.profile.id, 'mobile-1');
  assert.deepEqual(second.diagnostics.profile, second.profile);
  assert.ok(second.diagnostics.profile.applied.browser.includes('viewport'));
  assert.deepEqual(second.diagnostics.profile.ignored, []);
  for (const result of Object.values(second.results).filter(Boolean)) assert.equal(result.profile.id, 'mobile-1');
});
