'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../src');
const { isOptionalMetaTelemetry } = require('../src/capture/meta-telemetry');

const request = (url, overrides = {}) => ({
  url: () => url, method: () => 'POST', resourceType: () => 'xhr', isNavigationRequest: () => false, ...overrides,
});

test('optional Meta telemetry is limited to exact HTTPS native hosts in the same service family', () => {
  for (const hosts of [['instagram.com', 'www.instagram.com'], ['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net']]) {
    for (const source of hosts) for (const target of hosts) for (const resource of ['xhr', 'fetch', 'ping']) {
      for (const path of ['/ajax/bz', '/ajax/bz/?__a=1']) {
        assert.equal(isOptionalMetaTelemetry(request(`https://${target}${path}`, { resourceType: () => resource }),
          `https://${source}/@example`), true, `${source} -> ${target} ${resource} ${path}`);
      }
    }
  }
});

test('optional Meta telemetry rejects navigation, methods, resources and endpoints outside its exact boundary', () => {
  const source = 'https://www.threads.com/@example';
  const endpoint = 'https://www.threads.com/ajax/bz';
  const samples = [
    request(endpoint, { isNavigationRequest: () => true }),
    ...['GET', 'HEAD', 'PUT', 'DELETE', 'post'].map(method => request(endpoint, { method: () => method })),
    ...['document', 'script', 'image', 'stylesheet', 'websocket', 'other', undefined].map(type => request(endpoint, { resourceType: () => type })),
    ...['/api/graphql', '/graphql/query', '/ajax/bz/extra', '/ajax/bz.php', '/ajax/bz//', '/ajax/BZ', '/ajax/%62z']
      .map(path => request(`https://www.threads.com${path}`)),
  ];
  for (const value of samples) assert.equal(isOptionalMetaTelemetry(value, source), false);
});

test('optional Meta telemetry rejects external pages, cross-family requests, lookalikes, credentials and nonstandard ports', () => {
  const endpoint = 'https://www.threads.com/ajax/bz';
  for (const source of ['https://example.test/', 'https://www.instagram.com/example/', 'https://threads.com.evil.test/@example',
    'https://api.threads.com/@example', 'https://user:secret@www.threads.com/@example', 'https://www.threads.com:8443/@example',
    'http://www.threads.com/@example', 'http://www.threads.com:80/@example', '/@example', 'not a URL']) {
    assert.equal(isOptionalMetaTelemetry(request(endpoint), source), false, source);
  }
  for (const target of ['https://www.instagram.com/ajax/bz', 'https://www.facebook.com/ajax/bz',
    'https://threads.com.evil.test/ajax/bz', 'https://api.threads.com/ajax/bz', 'https://user:secret@www.threads.com/ajax/bz',
    'https://www.threads.com:8443/ajax/bz', 'http://www.threads.com/ajax/bz', 'http://www.threads.com:80/ajax/bz',
    '/ajax/bz', 'not a URL']) {
    assert.equal(isOptionalMetaTelemetry(request(target), 'https://www.threads.com/@example'), false, target);
  }
});

test('optional Meta telemetry handles malformed request objects and throwing accessors conservatively', () => {
  const source = 'https://www.threads.com/@example';
  for (const value of [null, {}, { url: 'https://www.threads.com/ajax/bz' }]) assert.equal(isOptionalMetaTelemetry(value, source), false);
  for (const method of ['url', 'method', 'resourceType', 'isNavigationRequest']) {
    const value = request('https://www.threads.com/ajax/bz', { [method]: () => { throw new Error('unreadable request metadata'); } });
    assert.equal(isOptionalMetaTelemetry(value, source), false, method);
  }
});

function browserFixture(source, uploadUrl, html) {
  const counters = { uploadAborts: 0, uploadResponds: 0, uploadContinues: 0,
    uploadHeaders: 0, uploadHasPostData: 0, uploadPostData: 0, uploadFetchPostData: 0,
    pageCloses: 0, browserCloses: 0, intercepted: false };
  const requests = [];
  let onRequest;
  function dispatch(url, navigation) {
    return new Promise(resolve => {
      onRequest({
        url: () => url, method: () => navigation ? 'GET' : 'POST', resourceType: () => navigation ? 'document' : 'xhr',
        isNavigationRequest: () => navigation,
        headers: () => {
          if (!navigation) counters.uploadHeaders++;
          return navigation ? {} : { 'content-type': 'multipart/form-data; boundary=authored-fixture' };
        },
        hasPostData: () => { if (!navigation) counters.uploadHasPostData++; return !navigation; },
        postData: () => { counters.uploadPostData++; throw new Error('lossy multipart data must never be used'); },
        fetchPostData: async () => { counters.uploadFetchPostData++; throw new Error('exact multipart bytes are unavailable'); },
        abort: async () => { if (!navigation) counters.uploadAborts++; resolve(); },
        respond: async () => { if (!navigation) counters.uploadResponds++; resolve(); },
        continue: async () => { if (!navigation) counters.uploadContinues++; resolve(); },
      });
    });
  }
  const page = {
    setRequestInterception: async enabled => { counters.intercepted = enabled; },
    on: (event, listener) => { if (event === 'request') onRequest = listener; },
    goto: async () => {
      assert.equal(counters.intercepted, true);
      assert.equal(typeof onRequest, 'function');
      await dispatch(source, true);
      await dispatch(uploadUrl, false);
      return { status: () => 200, headers: () => ({}) };
    },
    url: () => source, content: async () => html, close: async () => { counters.pageCloses++; },
  };
  const options = { mode: 'browser', profileRotation: 'off', consent: 'off', waitAfterLoad: 0, timeout: 5000,
    cacheTtlMs: 0, lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async url => {
      requests.push(url);
      assert.equal(url, source, 'only the captured document may reach the guarded HTTP transport');
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
    launchBrowser: async () => ({ newPage: async () => page, close: async () => { counters.browserCloses++; } }),
  };
  return { options, counters, requests };
}

const pages = [
  { platform: 'threads', source: 'https://www.threads.com/@example',
    post: 'https://www.threads.com/@example/post/AuthoredPost',
    html: '<article><a href="/@example/post/AuthoredPost"><time datetime="2026-12-01T12:00:00Z">Date</time></a><p>A public post.</p></article>' },
  { platform: 'instagram', source: 'https://www.instagram.com/example/',
    post: 'https://www.instagram.com/p/AuthoredPost/',
    html: '<article><header><a rel="author" href="/example/">Author</a></header><a href="/p/AuthoredPost/"><time datetime="2026-12-01T12:00:00Z">Date</time></a><p>A public post.</p></article>' },
];

test('guarded browser capture aborts known Meta telemetry before headers, body reads or HTTP forwarding', async () => {
  for (const value of pages) {
    const upload = new URL('/ajax/bz/?__a=1', value.source).href;
    const fixture = browserFixture(value.source, upload, value.html);
    const result = await api.extractPosts(value.source, fixture.options);
    assert.equal(result.captureMode, 'browser');
    assert.deepEqual(result.data.map(post => post.url), [value.post]);
    assert.equal(fixture.counters.uploadAborts, 1);
    for (const key of ['uploadHeaders', 'uploadHasPostData', 'uploadPostData', 'uploadFetchPostData', 'uploadResponds', 'uploadContinues']) {
      assert.equal(fixture.counters[key], 0, `${value.platform} ${key}`);
    }
    assert.deepEqual(fixture.requests, [value.source, value.source]);
    assert.equal(fixture.counters.pageCloses, 1);
    assert.equal(fixture.counters.browserCloses, 1);
  }
});

test('unrelated unreadable multipart requests still fail as resource errors instead of successful empty post lists', async () => {
  for (const value of pages) {
    const fixture = browserFixture(value.source, new URL('/api/graphql', value.source).href, value.html);
    await assert.rejects(api.extractPosts(value.source, fixture.options), error => {
      assert.ok(error instanceof api.FetcharyBrowserError);
      assert.equal(error.phase, 'resource');
      assert.match(error.message, /could not read complete browser request body/);
      return true;
    });
    assert.equal(fixture.counters.uploadAborts, 1);
    assert.ok(fixture.counters.uploadHeaders > 0);
    assert.ok(fixture.counters.uploadHasPostData > 0);
    assert.equal(fixture.counters.uploadResponds, 0);
    assert.equal(fixture.counters.uploadContinues, 0);
    assert.deepEqual(fixture.requests, [value.source, value.source]);
  }
});
