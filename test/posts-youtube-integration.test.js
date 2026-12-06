'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../src');
const { main } = require('../cli');

const profile = 'https://www.youtube.com/@example';
const channelId = 'UCAbCdEfGhIjKlMnOpQrStUv';
const channel = `https://www.youtube.com/channel/${channelId}`;
const id = 'AbCdEfGhI_1';
const otherId = 'AbCdEfGhI_2';
const watch = value => `https://www.youtube.com/watch?v=${value}`;
const article = (video = id, owner = profile) => `<article><header><a rel="author" href="${owner}">Author</a></header>`
  + `<a href="${watch(video)}"><time datetime="2026-12-01T12:00:00Z">Date</time></a><p>An authored YouTube post.</p></article>`;
function settings(html = article(), overrides = {}) {
  return { mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async () => new Response(html, { headers: { 'content-type': 'text/html' } }), ...overrides };
}
async function cli(url, flags, options, type = 'posts') {
  let stdout = ''; let stderr = '';
  const code = await main(['extract', type, url, ...flags], { options, recordHistory: false,
    stdout: { write: value => { stdout += value; } }, stderr: { write: value => { stderr += value; } } });
  return { code, stdout, stderr };
}

test('YouTube posts share the public API, dispatcher, isolated client and ESM contracts', async () => {
  const esm = await import('../src/index.js');
  assert.equal(esm.extractPosts, api.extractPosts);
  const client = api.createExtractor(settings());
  const results = [await api.extractPosts(profile, settings()),
    await api.extract(profile, { ...settings(), type: 'posts' }), await client.extractPosts(profile)];
  for (const result of results) {
    assert.equal(result.type, 'posts'); assert.equal(result.posts, result.data);
    assert.equal(result.data.length, 1);
    assert.equal(result.data[0].platform, 'youtube');
    assert.equal(result.data[0].id, id);
    assert.equal(result.data[0].url, watch(id));
    assert.equal(result.data[0].author, 'example');
    assert.equal(result.data[0].text, 'An authored YouTube post.');
    assert.equal(result.data[0].publishedAt, '2026-12-01T12:00:00.000Z');
  }
});

test('YouTube bare channel profiles capture their videos tab while retaining the original requested URL', async () => {
  for (const [requested, target, owner, author] of [
    [profile, `${profile}/videos`, profile, 'example'],
    [channel, `${channel}/videos`, channel, `channel/${channelId}`],
    [`${profile}/shorts`, `${profile}/shorts`, profile, 'example'],
    [`${profile}/streams`, `${profile}/streams`, profile, 'example'],
  ]) {
    const requests = [];
    const result = await api.extractPosts(requested, settings(article(id, owner), { fetch: async url => {
      requests.push(url);
      return new Response(article(id, owner), { headers: { 'content-type': 'text/html' } });
    } }));
    assert.deepEqual(requests, [target]);
    assert.equal(result.requestedUrl, requested);
    assert.equal(result.finalUrl, target);
    assert.equal(result.data[0].author, author);
  }
});

test('YouTube channel-post capture overrides cannot contaminate the generic page capture cache', async () => {
  const requests = [];
  const client = api.createExtractor(settings('', { cacheTtlMs: 45000, fetch: async url => {
    requests.push(url);
    assert.ok([profile, `${profile}/videos`].includes(url));
    return new Response(url === profile ? '<p>Profile landing page only.</p>' : article(), { headers: { 'content-type': 'text/html' } });
  } }));
  const landing = await client.extractText(profile);
  const posts = await client.extractPosts(profile);
  assert.equal(landing.data, 'Profile landing page only.');
  assert.equal(posts.cache.hit, false);
  assert.deepEqual(posts.data.map(post => post.url), [watch(id)]);
  posts.data[0].text = 'Changed by caller';
  const landingAgain = await client.extractText(profile);
  const postsAgain = await client.extractPosts(profile);
  assert.equal(landingAgain.cache.hit, true);
  assert.equal(landingAgain.data, landing.data);
  assert.equal(postsAgain.cache.hit, true);
  assert.equal(postsAgain.data[0].text, 'An authored YouTube post.');
  assert.deepEqual(requests, [profile, `${profile}/videos`]);
});

test('YouTube profile ownership and case-sensitive channel IDs exclude foreign or hidden post sources', async () => {
  const html = article() + article(otherId, 'https://www.youtube.com/@other')
    + `<div hidden>${article('HiddenVid_1')}</div>`
    + `<aside data-recommended-post>${article('Recommend_1')}</aside>`
    + '<article><a href="https://www.threads.com/@example/post/Other">Other platform</a></article>';
  const result = await api.extractPosts(profile, settings(html));
  assert.deepEqual(result.data.map(post => post.id), [id]);
  const differentCase = channel.replace('AbCd', 'abcd');
  const wrongChannel = await api.extractPosts(differentCase, settings(article(id, channel)));
  assert.deepEqual(wrongChannel.data, []);
  const unknownOwner = await api.extractPosts(profile, settings(`<a href="${watch(id)}">Unattributed video</a>`));
  assert.deepEqual(unknownOwner.data, []);
});

test('YouTube direct watch, short, live, embed and short-link aliases select only their case-sensitive video ID', async () => {
  const aliases = [watch(id), `https://youtu.be/${id}?feature=share`, `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}`, `https://www.youtube.com/embed/${id}`];
  const html = aliases.map(url => `<a href="${url}">Same video</a>`).join('') + `<a href="${watch(otherId)}">Another video</a>`;
  for (const url of aliases) {
    const requests = [];
    const result = await api.extractPosts(url, settings(html, { fetch: async target => {
      requests.push(target); return new Response(html, { headers: { 'content-type': 'text/html' } });
    } }));
    assert.deepEqual(result.data.map(post => post.url), [watch(id)]);
    assert.equal(result.data[0].author, null);
    assert.deepEqual(requests, [url]);
  }
});

test('YouTube DOM and JSON-LD sources honor caller selectors without leaking excluded metadata', async () => {
  const structured = `<script type="application/ld+json">${JSON.stringify({ '@type': 'VideoObject', url: watch(otherId),
    author: { url: profile }, description: 'Excluded structured post.', uploadDate: '2026-12-01T12:00:00Z' })}</script>`;
  const html = `<main>${article()}<aside>${article('IgnoredVid1')}</aside></main><main>${article('SecondMain1')}</main>${structured}`;
  const result = await api.extractPosts(profile, settings(html, { includeSelectors: ['main'], ignoreSelectors: ['aside'] }));
  assert.deepEqual(result.data.map(post => post.id), [id]);
  const requests = [];
  const options = settings(html, { fetch: async url => { requests.push(url); return new Response(html); } });
  await assert.rejects(api.extractPosts(profile, { ...options, includeSelectors: ['['] }), api.FetcharyValidationError);
  assert.deepEqual(requests, []);
});

test('YouTube posts render one empty scripted snapshot and retain usable HTTP results', async () => {
  let launches = 0; let closes = 0;
  const result = await api.extractPosts(profile, settings('<div id="app"></div><script src="/app.js"></script>', {
    mode: 'auto', waitAfterLoad: 0, launchBrowser: async () => {
      launches++;
      return { newPage: async () => ({ goto: async url => { assert.equal(url, `${profile}/videos`); },
        content: async () => article(), url: () => `${profile}/videos`, close: async () => { closes++; } }),
      close: async () => { closes++; } };
    },
  }));
  assert.equal(result.captureMode, 'browser');
  assert.deepEqual(result.data.map(post => post.url), [watch(id)]);
  assert.equal(result.requestedUrl, profile);
  assert.equal(launches, 1); assert.equal(closes, 2);
  const staticResult = await api.extractPosts(profile, settings(`${article()}<script></script>`, {
    mode: 'auto', launchBrowser: async () => assert.fail('known HTTP posts do not need rendering'),
  }));
  assert.equal(staticResult.captureMode, 'http');
});

test('YouTube HTTP errors and cancellation remain typed failures rather than empty post results', async () => {
  for (const status of [403, 999]) {
    await assert.rejects(api.extractPosts(profile, settings('', { mode: 'auto',
      launchBrowser: async () => assert.fail('HTTP failures do not produce browser fallback'),
      fetch: async () => status === 999 ? { status, headers: new Headers(), body: null }
        : new Response('Forbidden', { status }),
    })), error => error instanceof api.FetcharyFetchError && error.status === status);
  }
  let requests = 0;
  await assert.rejects(api.extractPosts(profile, settings('', { signal: AbortSignal.abort(),
    fetch: async () => { requests++; return new Response('must not fetch'); },
  })), api.FetcharyFetchError);
  assert.equal(requests, 0);
});

test('YouTube CLI post lists use canonical unique URLs and preserve the separate social-insights count flag', async () => {
  const html = `<main><a href="https://youtu.be/${id}">Short URL</a><a href="https://www.youtube.com/shorts/${id}">Same video</a>`
    + `<aside><a href="${watch(otherId)}">Ignore</a></aside></main>`;
  for (const flag of ['--list', '--urls-only']) {
    const result = await cli('https://example.test/', ['--include-selector', 'main', '--ignore-selector', 'aside', flag], settings(html));
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${watch(id)}\n`);
    const json = await cli('https://example.test/', [flag, '--json', '--include-selector', 'main', '--ignore-selector', 'aside'], settings(html));
    assert.equal(json.code, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).data[0].platform, 'youtube');
  }
  const counts = '<script>var ytInitialData = {"header":{"c4TabbedHeaderRenderer":{"videosCountText":{"simpleText":"7 videos"}}}};</script>';
  const selected = await cli(profile, ['--posts'], settings(counts), 'social-insights');
  assert.equal(selected.code, 0, selected.stderr);
  assert.equal(selected.stdout, '7\n');
});
