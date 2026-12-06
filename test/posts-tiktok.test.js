'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const api = require('../src');
const { postLinks } = require('../src/extract/posts');
const fs = require('node:fs');
const path = require('node:path');

const profile = 'https://www.tiktok.com/@creator';
const first = '7500000000000000001';
const second = '7500000000000000002';
const third = '7500000000000000003';
const url = (id, kind = 'video', author = 'creator') => `https://www.tiktok.com/@${author}/${kind}/${id}`;
// Authored reduced hydration data follows the named TikTok web payload shapes;
// it is not presented as a live profile response.
const script = (value, id = '__UNIVERSAL_DATA_FOR_REHYDRATION__') => `<script id="${id}" type="application/json">${JSON.stringify(value)}</script>`;
const detail = item => script({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { statusCode: 0, itemInfo: { itemStruct: item } } } });
const item = (id = first, extra = {}) => ({ id, author: { uniqueId: 'Creator' }, desc: 'A TikTok post.', createTime: '1704067200', ...extra });
const read = (html, target = profile, options = {}) => postLinks(parseHTML(html).document, target, options);

test('TikTok real anonymous profile capture stays unknown when the platform supplies no posts', async () => {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/social/tiktok-oliverjessner-profile-2026-12-06.html'), 'utf8');
  const target = 'https://www.tiktok.com/@oliverjessner';
  const state = JSON.parse(parseHTML(html).document.querySelector('script').textContent).__DEFAULT_SCOPE__['webapp.user-detail'];
  assert.equal(state.statusCode, 0);
  assert.equal(state.userInfo.stats.videoCount, 864);
  assert.deepEqual(state.userInfo.itemList, []);
  assert.deepEqual(read(html, target), []);
  const result = await api.extractPosts(target, { mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async () => new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  assert.deepEqual(result.data, []);
  assert.equal(result.posts, result.data);
  assert.equal(result.status, 200);
});

test('TikTok reads named universal video detail through the public API from one HTML capture', async () => {
  const requests = [];
  const html = detail(item(first, { video: { playAddr: 'https://media.example.test/play.mp4', cover: 'https://media.example.test/cover.jpg' } }));
  const result = await api.extractPosts(url(first), { mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async target => {
      requests.push(target);
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
  });
  assert.equal(result.type, 'posts');
  assert.equal(result.posts, result.data);
  assert.deepEqual(result.data, [{
    url: url(first), rawUrl: url(first), platform: 'tiktok', id: first, author: 'creator',
    text: 'A TikTok post.', publishedAt: '2024-01-01T00:00:00.000Z',
    media: [{ type: 'video', url: 'https://media.example.test/play.mp4' }], source: 'embedded-json',
  }]);
  assert.deepEqual(requests, [url(first)]);
});

test('TikTok profile extraction reads only IDs selected by the SIGI user-post list', () => {
  const html = script({
    ItemModule: { [first]: item(first), [second]: item(second), [third]: item(third) },
    ItemList: { 'user-post': { list: [second, first] }, 'user-liked': { list: [third] }, recommend: { list: [third] } },
  }, 'SIGI_STATE');
  assert.deepEqual(read(html).map(post => post.id), [second, first]);
  assert.deepEqual(read(script({ ItemModule: { [first]: item(first) } }, 'SIGI_STATE')), []);
});

test('TikTok direct pages can select one matching module item without a profile list', () => {
  const html = script({ ItemModule: { [first]: item(first), [second]: item(second) } }, 'SIGI_STATE');
  assert.deepEqual(read(html, url(first)).map(post => post.id), [first]);
  assert.deepEqual(read(html, url(first, 'video', 'other')), []);
});

test('TikTok resolves explicit string authors through UserModule users without guessing from the target', () => {
  const html = script({
    UserModule: { users: { creator: { id: '9001', uniqueId: 'Creator' }, other: { id: '9002', uniqueId: 'other' } } },
    ItemModule: { [first]: item(first, { author: '9001' }), [second]: item(second, { author: '9002' }) },
    ItemList: { 'user-post': { list: [first, second] } },
  }, 'SIGI_STATE');
  assert.deepEqual(read(html).map(post => post.id), [first]);
  assert.deepEqual(read(detail(item(first, { author: '9001' }))), []);
  assert.equal(read(detail(item(first, { author: 'creator' })))[0].author, 'creator');
  assert.deepEqual(read(detail(item(first, { author: null }))), []);
});

test('TikTok reads universal user-post lists but excludes same-author recommendation and liked scopes', () => {
  const html = script({ __DEFAULT_SCOPE__: {
    'webapp.user-post': { statusCode: 0, itemList: [item(first), item(second, { author: { uniqueId: 'other' } })] },
    'webapp.user-liked': { itemList: [item(third)] },
    'webapp.recommend-list': { itemList: [item(third)] },
  } });
  assert.deepEqual(read(html).map(post => post.id), [first]);
  assert.deepEqual(read(script({ itemList: [item(first)] })), []);
  assert.deepEqual(read(script({ recommendations: { __DEFAULT_SCOPE__: { 'webapp.user-post': { itemList: [item(third)] } } } })), []);
});

test('TikTok photo posts retain ordered image references and use photo permalinks', () => {
  const html = detail(item(first, {
    imagePost: { images: [
      { imageURL: { urlList: ['javascript:alert(1)', 'https://media.example.test/one.jpg', 'https://media.example.test/mirror.jpg'] } },
      { imageURL: { urlList: ['https://media.example.test/two.jpg'] } },
    ] },
    video: { playAddr: 'https://media.example.test/audio-placeholder.mp4', cover: 'https://media.example.test/cover.jpg' },
  }));
  const result = read(html, url(first, 'photo'));
  assert.equal(result[0].url, url(first, 'photo'));
  assert.deepEqual(result[0].media, [
    { type: 'image', url: 'https://media.example.test/one.jpg' },
    { type: 'image', url: 'https://media.example.test/two.jpg' },
  ]);
  assert.deepEqual(read(html, url(second, 'photo')), []);
});

test('TikTok media uses safe download and bitrate variants without exposing cover or subtitle URLs as post media', () => {
  const video = { playAddr: 'javascript:alert(1)', downloadAddr: 'https://user:secret@media.example.test/secret.mp4',
    bitrateInfo: [
      { PlayAddr: { UrlList: ['https://media.example.test/small.mp4'], Width: 320, Height: 180 } },
      { PlayAddr: { UrlList: ['https://media.example.test/large.mp4'], Width: 1920, Height: 1080 } },
    ], cover: 'https://media.example.test/cover.jpg', subtitleInfos: [{ Url: 'https://media.example.test/captions.vtt' }],
  };
  assert.deepEqual(read(detail(item(first, { video })))[0].media, [{ type: 'video', url: 'https://media.example.test/large.mp4' }]);
  assert.deepEqual(read(detail(item(first, { video: { downloadAddr: 'https://media.example.test/download.mp4' } })))[0].media,
    [{ type: 'video', url: 'https://media.example.test/download.mp4' }]);
});

test('TikTok DOM cards keep video covers separate from photo-post image attachments', () => {
  const card = (kind, id) => `<div data-e2e="user-post-item"><a href="${url(id, kind)}"><img src="https://media.example.test/${kind}.jpg"></a>`
    + '<p data-e2e="user-post-item-desc">A card description.</p></div>';
  const result = read(card('video', first) + card('photo', second));
  assert.equal(result[0].text, 'A card description.');
  assert.deepEqual(result[0].media, []);
  assert.deepEqual(result[1].media, [{ type: 'image', url: 'https://media.example.test/photo.jpg' }]);
});

test('TikTok rejects mismatched declared post URLs, item IDs and unavailable detail payloads', () => {
  for (const shareUrl of [url(second), url(first, 'video', 'other'), 'https://tiktok.com.evil.example/@creator/video/' + first,
    'https://user:secret@www.tiktok.com/@creator/video/' + first]) assert.deepEqual(read(detail(item(first, { shareUrl }))), []);
  const mismatchedModule = { ItemModule: { [first]: item(second) }, ItemList: { 'user-post': { list: [first] } } };
  assert.deepEqual(read(script(mismatchedModule, 'SIGI_STATE')), []);
  assert.deepEqual(read(script({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { statusCode: 10204, itemInfo: { itemStruct: item(first) } } } })), []);
  assert.deepEqual(read(detail(item(first, { id: Number(first) }))), []);
});

test('TikTok keeps missing metadata unavailable and normalizes reliable numeric creation times only', () => {
  const missing = read(detail({ id: first, author: { uniqueId: 'creator' } }))[0];
  assert.equal(missing.text, null);
  assert.equal(missing.publishedAt, null);
  assert.deepEqual(missing.media, []);
  assert.equal(read(detail(item(first, { createTime: 0 })))[0].publishedAt, '1970-01-01T00:00:00.000Z');
  for (const createTime of ['yesterday', '-1', '1.5', -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(read(detail(item(first, { createTime })))[0].publishedAt, null, String(createTime));
  }
});

test('TikTok source scripts obey include/ignore scopes and requested identities after redirects', () => {
  const html = '<main>' + detail(item(first)) + '</main><aside>' + detail(item(second)) + '</aside>';
  assert.deepEqual(read(html, profile, { includeSelectors: ['main'] }).map(post => post.id), [first]);
  assert.deepEqual(read(html, profile, { ignoreSelectors: ['main'] }).map(post => post.id), [second]);
  assert.deepEqual(read(detail(item(first)), 'https://www.tiktok.com/@creator', { requestedUrl: 'https://www.tiktok.com/@other' }), []);
  assert.deepEqual(read('<script type="application/json">{malformed}</script>'), []);
});

test('TikTok post lists share the snapshot traversal budget across hydration blocks', () => {
  const block = offset => script({ __DEFAULT_SCOPE__: { 'webapp.user-post': {
    itemList: Array.from({ length: 6000 }, (_, index) => item(String(7500000000000000000n + BigInt(offset + index)))),
  } } });
  const result = read(block(0) + block(6000));
  assert.ok(result.length > 6000, 'remaining budget can read the next source block');
  assert.ok(result.length <= 10000, 'the second block cannot reset the shared item budget');
});
