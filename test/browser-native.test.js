'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const api = require('../src');

const profile = 'https://www.tiktok.com/@creator';
const html = '<!doctype html><html><head><title>Creator</title></head><body><main>Native browser content</main></body></html>';
const postList = { status_code: 0, itemList: [{ id: '7299999999999999999', author: { uniqueId: 'creator' },
  desc: 'A post delivered by the browser API.', createTime: 1704067200 }] };

function filterAllows(filter, type) {
  const entries = filter ?? [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}];
  const entry = entries.find(candidate => candidate.type === undefined || candidate.type === type);
  return entry !== undefined && entry.exclude !== true;
}

// The launcher never starts Chromium. Its page exercises the production native
// capture path, including interception and CDP response events; only Fetchary's
// loopback CONNECT listener is real, and it receives no outbound connections.
function nativeBrowser({ interception = true, cdp = true, payload, subresource, browserHeaders = {}, status = 200,
  rawReadError, onRawRead, redirectCount = 0, renderedUrl = profile } = {}) {
  const state = { launches: [], pages: [], sessions: [], continued: [], aborted: [],
    browserSessions: [], requestHeaders: [], contextCloses: 0, pageCloses: 0, browserCloses: 0, navigation: 0, nodeRequests: 0 };
  state.launch = async settings => {
    state.launches.push(settings);
    function sessionFor(kind) {
      const session = new EventEmitter();
      session.commands = []; session.detached = false;
      session.send = async (method, options) => {
        session.commands.push({ method, options });
        // Model Chromium's actual browser-level validation so these API tests
        // cannot pass with a tab+page filter that real Chrome rejects.
        if (kind === 'browser' && method === 'Target.setAutoAttach' && options.autoAttach
          && filterAllows(options.filter, 'tab') && filterAllows(options.filter, 'page')) {
          throw Object.assign(new Error('Protocol error (Target.setAutoAttach): Filter should not simultaneously allow "tab" and "page", page targets are attached via tab targets'), { name: 'ProtocolError' });
        }
        if (method === 'Network.getResponseBody') return { body: JSON.stringify(payload), base64Encoded: false };
        if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'main-page', type: 'page', url: 'about:blank' } };
        if (method === 'Target.getTargets') return { targetInfos: [{ targetId: 'main-page', type: 'page', url: 'about:blank' }] };
        return {};
      };
      session.detach = async () => { session.detached = true; };
      (kind === 'browser' ? state.browserSessions : state.sessions).push(session);
      return session;
    }
    const browserSession = sessionFor('browser');
    const browser = {
      target: () => ({ createCDPSession: async () => browserSession }),
      createBrowserContext: async () => ({
        newPage: async () => {
          const page = new EventEmitter();
          state.pages.push(page);
          const pageSessions = [];
          if (cdp) page.createCDPSession = async () => {
            const session = sessionFor('page'); pageSessions.push(session); return session;
          };
          page.browser = () => browser;
          page.browserContext = () => ({ id: 'native-context' });
          const networkEvent = (name, event) => { for (const session of pageSessions) session.emit(name, event); };
          if (interception) page.setRequestInterception = async enabled => { page.interception = enabled; };
          page.setCacheEnabled = async enabled => { page.cacheEnabled = enabled; };
          page.setUserAgent = async value => { page.userAgent = value; };
          page.close = async () => { state.pageCloses++; };
          page.url = () => renderedUrl;
          page.content = async () => html;
          async function request(url, navigation, requestId) {
            let settle;
            const completed = new Promise(resolve => { settle = resolve; });
            const event = { id: requestId, url: () => url, isNavigationRequest: () => navigation,
              resourceType: () => navigation ? 'document' : 'fetch', method: () => 'GET', headers: () => ({ ...browserHeaders }),
              redirectChain: () => Array.from({ length: redirectCount }),
              continue: async options => { state.continued.push(url); state.requestHeaders.push({ url, headers: options?.headers }); settle(true); },
              abort: async () => { state.aborted.push(url); settle(false); },
              respond: async () => assert.fail('native browser requests must not be fulfilled by Node responses') };
            networkEvent('Network.requestWillBeSent', { requestId, request: { url }, type: navigation ? 'Document' : 'Fetch' });
            page.emit('request', event);
            return completed;
          }
          page.goto = async url => {
            state.navigation++;
            if (!await request(url, true, 'document')) throw new Error('navigation aborted');
            networkEvent('Network.responseReceived', { requestId: 'document', type: 'Document',
              response: { url, status, mimeType: 'text/html', headers: { 'content-type': 'text/html' } } });
            networkEvent('Network.dataReceived', { requestId: 'document', dataLength: Buffer.byteLength(html) });
            networkEvent('Network.loadingFinished', { requestId: 'document' });
            if (subresource) await request(subresource, false, 'subresource');
            if (payload) {
              const apiUrl = 'https://www.tiktok.com/api/post/item_list/?secUid=PRIVATE_QUERY';
              if (await request(apiUrl, false, 'posts')) {
                networkEvent('Network.responseReceived', { requestId: 'posts', type: 'Fetch',
                  response: { url: apiUrl, status: 200, mimeType: 'application/json', headers: { 'content-type': 'application/json' } } });
                networkEvent('Network.dataReceived', { requestId: 'posts', dataLength: Buffer.byteLength(JSON.stringify(payload)) });
                networkEvent('Network.loadingFinished', { requestId: 'posts' });
              }
            }
            return { status: () => status, headers: () => ({ 'content-type': 'text/html' }), url: () => url,
              buffer: async () => {
                onRawRead?.();
                if (rawReadError) throw rawReadError;
                return Buffer.from(html);
              } };
          };
          return page;
        },
        close: async () => { state.contextCloses++; },
      }),
      newPage: async () => assert.fail('native captures must use an isolated context'),
      close: async () => { state.browserCloses++; },
    };
    return browser;
  };
  state.options = { mode: 'browser', browserTransport: 'native', profileRotation: 'off', consent: 'off',
    waitAfterLoad: 0, timeout: 2000, lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    launchBrowser: state.launch, fetch: async () => { state.nodeRequests++; assert.fail('native capture must bypass Node HTTP, including preflight'); } };
  return state;
}

test('native mode bypasses Node preflight and resource forwarding while keeping Chromium behind a CONNECT proxy', { timeout: 5000 }, async () => {
  const state = nativeBrowser();
  const result = await api.extractHtml(profile, state.options);
  assert.equal(result.captureMode, 'browser');
  assert.equal(result.status, 200);
  assert.equal(result.contentType, 'text/html');
  assert.equal(result.data, html);
  assert.equal(state.nodeRequests, 0);
  assert.deepEqual(state.continued, [profile]);
  assert.deepEqual(state.aborted, []);
  assert.equal(state.pages[0].interception, true);
  assert.equal(state.pages[0].cacheEnabled, false);

  const args = state.launches[0].args;
  const proxyArgument = args.find(argument => argument.startsWith('--proxy-server='));
  assert.ok(proxyArgument);
  const proxy = new URL(proxyArgument.slice('--proxy-server='.length));
  assert.equal(proxy.protocol, 'http:');
  assert.equal(proxy.hostname, '127.0.0.1');
  assert.ok(Number(proxy.port) > 0);
  assert.ok(args.includes('--proxy-bypass-list=<-loopback>'));
  assert.ok(args.includes('--disable-quic'));
  assert.ok(!args.some(argument => argument.includes('direct://')));
  assert.ok(state.sessions.some(session => session.commands.some(command => command.method === 'Network.setBypassServiceWorker' && command.options.bypass === true)));
  assert.ok(state.browserSessions[0].commands.some(command => command.method === 'Browser.setDownloadBehavior'
    && command.options.behavior === 'deny' && command.options.browserContextId === 'native-context'));
  assert.equal(state.contextCloses, 1);
  assert.equal(state.pageCloses, 1);
  assert.equal(state.browserCloses, 1);
  assert.ok(state.sessions.every(session => session.detached));
  assert.ok(state.browserSessions.every(session => session.detached));
});

test('native TikTok extraction consumes the actual post-list response without exposing API URLs', { timeout: 5000 }, async () => {
  const state = nativeBrowser({ payload: postList });
  const result = await api.extractPosts(profile, state.options);
  assert.equal(result.posts.length, 1);
  assert.equal(result.posts[0].id, postList.itemList[0].id);
  assert.equal(result.posts[0].author, 'creator');
  assert.equal(result.posts[0].text, postList.itemList[0].desc);
  assert.equal(result.posts[0].publishedAt, '2024-01-01T00:00:00.000Z');
  assert.equal(result.posts[0].url, `https://www.tiktok.com/@creator/video/${postList.itemList[0].id}`);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_QUERY'));
  assert.equal(state.nodeRequests, 0);
});

test('native captures use fresh browser contexts and do not cache snapshots or post payloads', { timeout: 5000 }, async () => {
  const state = nativeBrowser({ payload: postList });
  const extractor = api.createExtractor({ ...state.options, cacheTtlMs: 120000 });
  try {
    const first = await extractor.extractPosts(profile);
    const second = await extractor.extractPosts(profile);
    assert.equal(first.posts.length, 1);
    assert.equal(second.posts.length, 1);
    assert.equal(first.cache.hit, false);
    assert.equal(second.cache.hit, false);
    assert.equal(first.cache.ttlMs, 0);
    assert.equal(second.cache.ttlMs, 0);
    assert.equal(state.launches.length, 2);
    assert.equal(state.pages.length, 2);
    assert.equal(state.contextCloses, 2);
    assert.equal(state.browserCloses, 2);
    assert.ok(state.sessions.every(session => session.detached));
  } finally { await extractor.close?.(); }
});

test('native mode fails closed when a custom page lacks interception or CDP response observation', { timeout: 5000 }, async t => {
  for (const unsupported of [{ interception: false }, { cdp: false }]) await t.test(JSON.stringify(unsupported), async () => {
    const state = nativeBrowser(unsupported);
    await assert.rejects(api.extractHtml(profile, { ...state.options, allowPrivateNetwork: true }), api.FetcharyBrowserError);
    assert.equal(state.nodeRequests, 0);
    assert.equal(state.navigation, 0);
    assert.equal(state.browserCloses, 1);
    assert.equal(state.contextCloses, 1);
  });
});

test('native mode rejects private subrequests before request.continue and without using Node HTTP', { timeout: 5000 }, async () => {
  const privateUrl = 'https://127.0.0.1/private';
  const state = nativeBrowser({ subresource: privateUrl });
  await assert.rejects(api.extractHtml(profile, state.options), api.FetcharyBrowserError);
  assert.deepEqual(state.continued, [profile]);
  assert.deepEqual(state.aborted, [privateUrl]);
  assert.equal(state.nodeRequests, 0);
  assert.equal(state.browserCloses, 1);
});

test('native continuation keeps caller credentials on their origin and strips them from foreign resources', { timeout: 5000 }, async () => {
  const foreign = 'https://cdn.example.test/resource';
  const state = nativeBrowser({ subresource: foreign, browserHeaders: { authorization: 'Bearer fixture-secret',
    'x-api-key': 'fixture-key', accept: '*/*' } });
  await api.extractHtml(profile, { ...state.options, headers: { authorization: 'Bearer fixture-secret', 'x-api-key': 'fixture-key' } });
  const ownHeaders = state.requestHeaders.find(request => request.url === profile).headers;
  const foreignHeaders = state.requestHeaders.find(request => request.url === foreign).headers;
  assert.equal(ownHeaders.authorization, 'Bearer fixture-secret');
  assert.equal(ownHeaders['x-api-key'], 'fixture-key');
  assert.equal(foreignHeaders.authorization, undefined);
  assert.equal(foreignHeaders['x-api-key'], undefined);
  assert.equal(foreignHeaders.accept, '*/*');
  assert.equal(state.nodeRequests, 0);
});

test('native transport rejects ordinary HTTP rather than falling back to Node networking', { timeout: 5000 }, async () => {
  const state = nativeBrowser();
  await assert.rejects(api.extractHtml('http://www.tiktok.com/@creator', state.options));
  assert.equal(state.nodeRequests, 0);
  assert.equal(state.navigation, 0);
});

test('native document read failures retain a typed safe error and clean up browser resources', { timeout: 5000 }, async () => {
  const state = nativeBrowser({ rawReadError: new Error('PRIVATE_RAW_READ_DETAILS') });
  await assert.rejects(api.extractHtml(profile, state.options), error => {
    assert.ok(error instanceof api.FetcharyBrowserError);
    assert.equal(error.phase, 'snapshot');
    assert.ok(!error.message.includes('PRIVATE_RAW_READ_DETAILS'));
    return true;
  });
  assert.equal(state.nodeRequests, 0);
  assert.equal(state.contextCloses, 1);
  assert.equal(state.browserCloses, 1);
  assert.ok(state.sessions.every(session => session.detached));
  assert.ok(state.browserSessions.every(session => session.detached));
});

test('caller cancellation during the native document read closes the capture without returning partial content', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const state = nativeBrowser({ onRawRead: () => controller.abort(new Error('fixture cancellation')) });
  await assert.rejects(api.extractHtml(profile, { ...state.options, signal: controller.signal }), api.FetcharyFetchError);
  assert.equal(state.nodeRequests, 0);
  assert.equal(state.contextCloses, 1);
  assert.equal(state.browserCloses, 1);
  assert.ok(state.sessions.every(session => session.detached));
  assert.ok(state.browserSessions.every(session => session.detached));
});

test('native requests enforce the existing ten-redirect bound before continuing the next request', { timeout: 5000 }, async () => {
  const allowed = nativeBrowser({ redirectCount: 10 });
  assert.equal((await api.extractHtml(profile, allowed.options)).data, html);
  assert.deepEqual(allowed.continued, [profile]);
  const rejected = nativeBrowser({ redirectCount: 11 });
  await assert.rejects(api.extractHtml(profile, rejected.options), api.FetcharyBrowserError);
  assert.deepEqual(rejected.continued, []);
  assert.deepEqual(rejected.aborted, [profile]);
  assert.equal(rejected.nodeRequests, 0);
  assert.equal(rejected.browserCloses, 1);
});

test('native raw navigation metadata remains attached to its own response after a later page navigation', { timeout: 5000 }, async () => {
  const laterUrl = 'https://www.tiktok.com/@other';
  const state = nativeBrowser({ renderedUrl: laterUrl });
  const result = await api.extractHtml(profile, state.options);
  assert.equal(result.requestedUrl, profile);
  assert.equal(result.rawFinalUrl, profile);
  assert.equal(result.finalUrl, laterUrl);
  assert.equal(state.nodeRequests, 0);
});
