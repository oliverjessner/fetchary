'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const api = require('../src');

const profile = 'https://www.linkedin.com/in/example';
const activity = { $type: 'com.linkedin.voyager.feed.render.UpdateV2', updateMetadata: { urn: 'urn:li:activity:1001' },
  actor: { navigationContext: { actionTarget: profile } }, commentary: { text: { text: 'Delivered by the profile feed.' } }, createdAt: 1704067200000 };
const shell = '<!doctype html><html><head><title>Example | LinkedIn</title><link rel="icon" href="data:,"></head><body><main id="app"></main><script>fetch("/voyager/api/graphql?queryId=PRIVATE_QUERY").then(r => r.json());</script></body></html>';
const options = { profileRotation: 'off', consent: 'off', allowPrivateNetwork: true, waitAfterLoad: 200, timeout: 10000,
  lookup: async () => [{ address: '93.184.216.34', family: 4 }] };

test('real guarded Chromium reads structured LinkedIn feed data with one document request', { timeout: 20000 }, async () => {
  api.configureLinkedIn({ minIntervalMs: 0, requestsPerWindow: 1000, backoffBaseMs: 0 });
  const requests = [];
  const result = await api.extractPosts(profile, { ...options, mode: 'browser', fetch: async target => {
    requests.push(new URL(target).pathname);
    return new Response(target === profile ? shell : JSON.stringify({ data: { elements: [activity] } }),
      { headers: { 'content-type': target === profile ? 'text/html' : 'application/json' } });
  } });
  assert.equal(requests.filter(value => value === '/in/example').length, 1);
  assert.equal(result.posts.length, 1);
  assert.equal(result.posts[0].id, 'activity:1001');
  assert.equal(result.posts[0].author, 'in/example');
  assert.equal(result.posts[0].text, activity.commentary.text.text);
  assert.equal(result.posts[0].publishedAt, '2024-01-01T00:00:00.000Z');
  assert.equal(result.linkedin.state, 'extracted');
  assert.equal(result.linkedin.requests, 2);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_QUERY/);
});

test('real auto fallback replays its HTTP document and shares the entire retry budget with browser resources', { timeout: 20000 }, async () => {
  const requests = []; let documents = 0;
  await assert.rejects(api.extractPosts(profile, { ...options, mode: 'auto', cacheTtlMs: 0, fetch: async target => {
    requests.push(new URL(target).pathname);
    if (target === profile && ++documents === 2) return new Response(shell, { headers: { 'content-type': 'text/html' } });
    return new Response('', { status: 429, headers: { 'retry-after': '0' } });
  } }), error => {
    assert.equal(error.linkedin.state, 'rate_limited'); assert.equal(error.linkedin.attempts, 3);
    assert.equal(error.linkedin.requests, 3); assert.equal(error.linkedin.retries, 1); return true;
  });
  assert.deepEqual(requests, ['/in/example', '/in/example', '/voyager/api/graphql']);
});

test('native Chromium restrictions stop HTTP jobs through the same cooldown without a Node preflight', { timeout: 20000 }, async t => {
  api.configureLinkedIn({ maxAttempts: 1, maxElapsedMs: 10000 });
  const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures/tls', name));
  let requests = 0;
  const sockets = new Set();
  const server = https.createServer({ key: fixture('leaf-key.pem'), cert: fixture('selfsigned.pem') }, (request, response) => {
    requests++;
    response.writeHead(429, { 'retry-after': '60', 'content-type': 'text/html' }); response.end('<title>Rate limited</title>');
  });
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve); server.closeAllConnections(); for (const socket of sockets) socket.destroy();
  }));
  const target = `https://www.linkedin.com:${server.address().port}/in/example`;
  const native = await api.extractSocialInsights(target, { ...options, browserTransport: 'native', mode: 'browser',
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    fetch: async () => assert.fail('native capture must not start a Node HTTP preflight') });
  assert.equal(native.linkedin.state, 'rate_limited'); assert.equal(native.status, 429);
  assert.equal(native.followers, null); assert.equal(requests, 1);
  const http = await api.extractSocialInsights(profile + '?trk=another-profile', { ...options, mode: 'http',
    fetch: async () => assert.fail('HTTP must respect the native cooldown') });
  assert.equal(http.linkedin.state, 'rate_limited'); assert.equal(http.linkedin.requests, 0);
  assert.ok(http.linkedin.retryAt >= native.linkedin.retryAt);
});

test('a LinkedIn cooldown does not delay another platform through optional Insight telemetry', { timeout: 15000 }, async () => {
  assert.equal(api.getLinkedInStatus().state, 'cooldown');
  const target = 'https://other.example.test/'; const requests = [];
  const body = '<html><head><link rel="icon" href="data:,"><script src="https://snap.licdn.com/li.lms-analytics/insight.min.js"></script></head><body><main>Other platform works</main><img src="https://px.ads.linkedin.com/collect?pid=12345"></body></html>';
  const result = await api.extractText(target, { ...options, mode: 'browser', waitAfterLoad: 0, fetch: async value => {
    requests.push(value); assert.equal(new URL(value).hostname, 'other.example.test'); return new Response(body, { headers: { 'content-type': 'text/html' } });
  } });
  assert.match(result.data, /Other platform works/); assert.equal(requests.length, 2);
});
