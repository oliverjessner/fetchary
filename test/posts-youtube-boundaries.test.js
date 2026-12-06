'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const { postLinks } = require('../src/extract/posts');
const { createCollector, postIdentity, profileAuthor, postsCaptureUrl } = require('../src/extract/posts/common');

const profile = 'https://www.youtube.com/@boundary';
const channelId = 'UCAbCdEfGhIjKlMnOpQrStUv';
const otherChannelId = 'UCZbCdEfGhIjKlMnOpQrStUv';
const first = 'BoundaryA_1';
const second = 'BoundaryA_2';
const watch = id => `https://www.youtube.com/watch?v=${id}`;
const script = value => `<script type="application/json">${JSON.stringify(value)}</script>`;
const read = html => postLinks(parseHTML(html).document, `${profile}/videos`, { requestedUrl: profile });
const card = (id, title) => ({ richItemRenderer: { content: { videoRenderer: {
  videoId: id, title: title === undefined ? undefined : { simpleText: title },
  navigationEndpoint: { watchEndpoint: { videoId: id }, commandMetadata: { webCommandMetadata: { url: `/watch?v=${id}` } } },
} } } });
function channel(cards, id = channelId) {
  return {
    metadata: { channelMetadataRenderer: { externalId: id, channelUrl: `https://www.youtube.com/channel/${id}`, vanityChannelUrl: profile } },
    contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: {
      selected: true, endpoint: { browseEndpoint: { browseId: id }, commandMetadata: { webCommandMetadata: { url: '/@boundary/videos' } } },
      content: { richGridRenderer: { contents: cards } },
    } }] } },
  };
}

test('YouTube channel and handle aliases merge only when their stable channel ownership agrees', () => {
  const ctx = createCollector(parseHTML('<html><body></body></html>').document, 'https://example.test/');
  ctx.add(watch(first), 'embedded-json', { author: `channel/${channelId}`, authorAliases: ['boundary'] });
  ctx.add(watch(first), 'embedded-json', { author: 'boundary', authorAliases: [`channel/${channelId}`], text: 'Same channel.' });
  assert.equal(ctx.results.length, 1);
  assert.equal(ctx.results[0].author, 'boundary');
  assert.equal(ctx.results[0].text, 'Same channel.');
  ctx.add(watch(first), 'embedded-json', { author: 'renamed', authorAliases: [`channel/${channelId}`],
    media: [{ type: 'image', url: 'https://media.example.test/same-owner.jpg' }] });
  assert.deepEqual(ctx.results[0].media, [{ type: 'image', url: 'https://media.example.test/same-owner.jpg' }]);
});

test('YouTube conflicting stable channel IDs cannot enrich a video merely by claiming the same handle', () => {
  const result = read(script(channel([card(first)]))
    + script(channel([card(first, 'Foreign channel title must not fill the missing text.')], otherChannelId)));
  assert.equal(result.length, 1);
  assert.equal(result[0].author, 'boundary');
  assert.equal(result[0].text, null);
});

test('YouTube one candidate cannot claim two distinct stable channel owners', () => {
  const ctx = createCollector(parseHTML('<html><body></body></html>').document, 'https://example.test/');
  ctx.add(watch(first), 'embedded-json', { author: 'boundary',
    authorAliases: [`channel/${channelId}`, `channel/${otherChannelId}`], text: 'Ambiguous owner.' });
  assert.deepEqual(ctx.results, []);
});

test('YouTube identities reject lookalike hosts, malformed IDs and ambiguous watch parameters', () => {
  for (const url of [
    `https://youtube.com.evil.test/watch?v=${first}`, `https://api.youtube.com/watch?v=${first}`,
    `https://youtube-nocookie.com.evil.test/embed/${first}`, `https://youtu.be.evil.test/${first}`,
    `https://www.youtube.com/watch?v=${first}&v=${second}`, `https://www.youtube.com/watch?v=${first}&%76=${second}`,
    `https://www.youtube.com/watch?v=${first.slice(0, -1)}`, `https://www.youtube.com/watch?v=${first}x`,
    `https://www.youtube.com/watch?v=B%D0%BEundaryA_1`, `https://youtu.be/${first}/extra`,
    `https://www.youtube-nocookie.com/watch?v=${first}`, `https://user:secret@www.youtube.com/watch?v=${first}`,
  ]) assert.equal(postIdentity(url), null, url);
  for (const url of [`https://music.youtube.com/watch?v=${first}`, `https://m.youtube.com/live/${first}`,
    `https://www.youtube-nocookie.com/embed/${first}`]) {
    assert.equal(postIdentity(url).url, watch(first));
  }
  assert.notEqual(postIdentity(watch(first)).id, postIdentity(watch(first.toLowerCase())).id);
});

test('YouTube Unicode handles normalize while opaque channel IDs retain case and exact host boundaries', () => {
  const unicode = '日本語.Ä';
  assert.equal(profileAuthor('youtube', `@${unicode}`), '日本語.ä');
  for (const host of ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']) {
    assert.equal(profileAuthor('youtube', `https://${host}/@${encodeURIComponent(unicode)}/videos`), '日本語.ä');
  }
  assert.equal(profileAuthor('youtube', `channel/${channelId}`), `channel/${channelId}`);
  assert.equal(profileAuthor('youtube', `https://www.youtube.com/channel/${channelId}/shorts`), `channel/${channelId}`);
  assert.notEqual(profileAuthor('youtube', `channel/${channelId}`), profileAuthor('youtube', `channel/${channelId.replace('AbCd', 'abcd')}`));
  for (const url of ['https://youtu.be/@boundary', 'https://www.youtu.be/@boundary', 'https://api.youtube.com/@boundary',
    'https://www.youtube-nocookie.com/@boundary', 'https://youtube.com.evil.test/@boundary',
    'https://www.youtube.com:8443/@boundary', 'https://www.youtube.com/@name%20with%20spaces',
    'https://www.youtube.com/channel/UCshort']) assert.equal(profileAuthor('youtube', url), null, url);
});

test('YouTube capture URL rewriting only changes validated bare channel paths', () => {
  for (const path of ['@boundary', `channel/${channelId}`, 'c/Boundary', 'user/Boundary']) {
    assert.equal(postsCaptureUrl(`https://www.youtube.com/${path}?hl=en`), `https://www.youtube.com/${path}/videos?hl=en`);
  }
  for (const url of [watch(first), `${profile}/videos`, `${profile}/shorts`, `${profile}/streams`,
    'https://api.youtube.com/@boundary', 'https://youtu.be/@boundary', 'https://www.youtube.com/@boundary/about',
    'https://www.youtube.com/channel/UCshort']) assert.equal(postsCaptureUrl(url), url, url);
});

test('YouTube hydration accepts leading known assignments without evaluating trailing code or quoted examples', () => {
  const data = JSON.stringify(channel([card(first, 'A bounded hydration record.')]));
  globalThis.__fetcharyYoutubeBoundaryExecuted = false;
  try {
    for (const assignment of ['window.ytInitialData', 'var ytInitialData', 'window["ytInitialData"]', "window['ytInitialData']"]) {
      const html = `<script>/* public state */\n// retained comment\n${assignment} = ${data}; globalThis.__fetcharyYoutubeBoundaryExecuted = true;</script>`;
      assert.deepEqual(read(html).map(post => post.id), [first], assignment);
    }
    for (const content of [`const sample = 'window.ytInitialData = ${data}';`,
      `const sample = \`window.ytInitialData = ${data}\`;`, `// window.ytInitialData = ${data}`,
      `function example(){ window.ytInitialData = ${data}; }`, `window.ytInitialData = JSON.parse(${JSON.stringify(data)});`]) {
      assert.deepEqual(read(`<script>${content}</script>`), []);
    }
    assert.deepEqual(read(`<script type="application/json">window.ytInitialData = ${data};</script>`), []);
    assert.equal(globalThis.__fetcharyYoutubeBoundaryExecuted, false);
  } finally { delete globalThis.__fetcharyYoutubeBoundaryExecuted; }
});

test('YouTube embedded traversal budget persists across scripts without limiting later DOM discovery', () => {
  const repeated = Array.from({ length: 11000 }, () => card(first, 'Earlier captured record.'));
  const third = 'BoundaryA_3';
  const html = script(channel(repeated)) + script(channel([card(second, 'Beyond the snapshot traversal budget.')]))
    + `<article><header><a rel="author" href="${profile}">Owner</a></header><a href="${watch(third)}">A later DOM post</a></article>`;
  assert.deepEqual(read(html).map(post => post.id), [first, third]);
  const unrelated = script({ examples: Array.from({ length: 11000 }, () => ({})) });
  assert.deepEqual(read(unrelated + script(channel([card(second, 'Actual channel data.')]))).map(post => post.id), [second]);
});
