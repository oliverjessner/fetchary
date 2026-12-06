'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../src');

const profile = 'https://www.threads.com/@example';
const post = `${profile}/post/AbC123`;
const html = `<article><a href="${post}"><time datetime="2026-12-05T12:00:00Z">Yesterday</time></a><p>A public post.</p></article>`;
function options(body = html, overrides = {}) {
  return { mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async () => new Response(body, { headers: { 'content-type': 'text/html' } }), ...overrides };
}

test('posts API, dispatcher, named ESM export and isolated clients expose the same result', async () => {
  const esm = await import('../src/index.js');
  assert.equal(esm.extractPosts, api.extractPosts);
  const direct = await api.extractPosts(profile, options());
  const dispatched = await api.extract(profile, { ...options(), type: 'posts' });
  const client = api.createExtractor(options());
  const isolated = await client.extractPosts(profile);
  for (const result of [direct, dispatched, isolated]) {
    assert.equal(result.type, 'posts');
    assert.equal(result.posts, result.data);
    assert.deepEqual(result.data.map(value => value.url), [post]);
    assert.equal(result.data[0].text, 'A public post.');
    assert.equal(result.data[0].publishedAt, '2026-12-05T12:00:00.000Z');
    assert.equal(result.status, 200);
  }
  assert.deepEqual(dispatched.data, direct.data);
  assert.deepEqual(isolated.data, direct.data);
});

test('cached posts are reconstructed without sharing caller mutations or requesting post targets', async () => {
  const requests = [];
  const client = api.createExtractor(options(html, { cacheTtlMs: 45000, fetch: async url => {
    requests.push(url);
    return new Response(html, { headers: { 'content-type': 'text/html' } });
  } }));
  const first = await client.extractPosts(profile);
  first.data[0].text = 'Changed by caller';
  first.data[0].media.push({ type: 'image', url: 'https://example.test/changed.png' });
  const second = await client.extract(profile, { type: 'posts' });
  assert.equal(second.cache.hit, true);
  assert.equal(second.data[0].text, 'A public post.');
  assert.deepEqual(second.data[0].media, []);
  assert.deepEqual(requests, [profile]);
});

test('posts participate in explicit-start jobs using the existing result stream', async () => {
  const requests = [];
  const client = api.createExtractor(options(html, { fetch: async url => {
    requests.push(url);
    return new Response(html, { headers: { 'content-type': 'text/html' } });
  } }));
  const job = client.createJob({ urls: [profile], extract: ['posts'] });
  const results = [];
  job.on('result', event => results.push(event.data.result));
  assert.deepEqual(requests, []);
  const summary = await job.start();
  assert.equal(summary.status, 'completed');
  assert.equal(summary.completed, 1);
  assert.equal(summary.failed, 0);
  assert.deepEqual(results[0].data.map(value => value.url), [post]);
  assert.deepEqual(requests, [profile]);
});

test('auto renders an empty scripted posts snapshot once and keeps usable HTTP posts', async () => {
  let launches = 0; let closes = 0;
  const launchBrowser = async () => {
    launches++;
    return { newPage: async () => ({ goto: async () => {}, content: async () => html, url: () => profile,
      close: async () => { closes++; } }), close: async () => { closes++; } };
  };
  const rendered = await api.extractPosts(profile, options('<div id="app"></div><script src="/app.js"></script>', {
    mode: 'auto', waitAfterLoad: 0, launchBrowser,
  }));
  assert.equal(rendered.captureMode, 'browser');
  assert.deepEqual(rendered.data.map(value => value.url), [post]);
  assert.equal(launches, 1);
  assert.equal(closes, 2);
  const staticResult = await api.extractPosts(profile, options(`${html}<script></script>`, {
    mode: 'auto', launchBrowser: async () => assert.fail('usable HTTP posts do not need rendering'),
  }));
  assert.equal(staticResult.captureMode, 'http');
  assert.equal(staticResult.data.length, 1);
});

test('posts do not attribute another profile or author after HTTP redirects', async () => {
  for (const [requested, redirected, body] of [
    [profile, 'https://www.threads.com/@other', '<a href="/@other/post/Other">Other profile</a>'],
    [post, 'https://www.threads.com/@other/post/AbC123', '<a href="/@other/post/AbC123">Other author</a>'],
  ]) {
    const result = await api.extractPosts(requested, options('', { fetch: async url => url === requested
      ? new Response(null, { status: 302, headers: { location: redirected } })
      : new Response(body, { headers: { 'content-type': 'text/html' } }) }));
    assert.equal(result.finalUrl, redirected);
    assert.deepEqual(result.data, []);
  }
});

test('non-HTML, unsupported, login and challenge snapshots return no posts without browser fallback', async () => {
  for (const [body, contentType] of [
    [html, 'text/plain'],
    ['<a href="https://www.instagram.com/p/Other/">Other platform</a>', 'text/html'],
    [`<title>Log in to Threads</title>${html}<script></script>`, 'text/html'],
    [`<title>Verify you are human</title>${html}<script></script>`, 'text/html'],
  ]) {
    const result = await api.extractPosts(profile, options(body, { mode: 'auto',
      fetch: async () => new Response(body, { headers: { 'content-type': contentType } }),
      launchBrowser: async () => assert.fail('no browser fallback for these snapshots'),
    }));
    assert.deepEqual(result.data, []);
  }
});

test('posts validate scopes and URLs before requests and preserve bounded transport failures', async () => {
  let requests = 0;
  const settings = options(html, { fetch: async () => {
    requests++;
    return new Response(html, { headers: { 'content-type': 'text/html' } });
  } });
  for (const invalid of [null, { includeSelectors: ['['] }, { ignoreSelectors: 'article' }]) {
    await assert.rejects(api.extractPosts(profile, invalid === null ? null : { ...settings, ...invalid }), api.FetcharyValidationError);
  }
  await assert.rejects(api.extractPosts('file:///private', settings), api.FetcharyValidationError);
  assert.equal(requests, 0);
  await assert.rejects(api.extractPosts(profile, { ...settings, signal: AbortSignal.abort() }), api.FetcharyFetchError);
  assert.equal(requests, 0);
  await assert.rejects(api.extractPosts(profile, { ...settings, maxResponseBytes: 4 }), api.FetcharyFetchError);
  await assert.rejects(api.extractPosts(profile, options('', { fetch: async () => new Response('Forbidden', { status: 403 }) })), api.FetcharyFetchError);
});
