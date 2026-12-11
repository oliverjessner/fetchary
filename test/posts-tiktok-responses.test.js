'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const { postLinks } = require('../src/extract/posts');

const profile = 'https://www.tiktok.com/@creator';
const first = '7500000000000000001';
const second = '7500000000000000002';
const url = id => `${profile}/video/${id}`;
// Authored endpoint data exercises the response contract, not live delivery.
const item = (id = first, extra = {}) => ({ id, author: { uniqueId: 'Creator' }, desc: 'A captured post.',
  createTime: '1704067200', video: { playAddr: 'https://media.example.test/play.mp4' }, ...extra });
const response = (items = [item()], extra = {}) => ({ status_code: 0, itemList: items, ...extra });
const script = value => `<script type="application/json">${JSON.stringify(value)}</script>`;
const read = (postResponses, html = '', options = {}, pageUrl = profile) =>
  postLinks(parseHTML(html).document, pageUrl, { postResponses, ...options });

test('TikTok captured post responses supply proven profile posts without DOM cards', () => {
  assert.deepEqual(read([response()]), [{ url: url(first), rawUrl: url(first), platform: 'tiktok', id: first,
    author: 'creator', text: 'A captured post.', publishedAt: '2024-01-01T00:00:00.000Z',
    media: [{ type: 'video', url: 'https://media.example.test/play.mp4' }], source: 'embedded-json' }]);
  assert.deepEqual(read([{ statusCode: 0, itemList: [item()] }]).map(post => post.id), [first]);
});

test('TikTok captured post responses require an explicit successful endpoint status', () => {
  for (const root of [null, [], {}, { itemList: [item()] }, { status_code: 0, itemList: {} },
    response(undefined, { status_code: '0' }), response(undefined, { status_code: 10216 }),
    response(undefined, { statusCode: 10216 }), response(undefined, { status_code: null }),
    { statusCode: false, itemList: [item()] }]) {
    assert.deepEqual(read([root]), [], JSON.stringify(root));
  }
});

test('TikTok captured post responses retain author and declared post identity checks', () => {
  const root = response([item(), item(second, { author: { uniqueId: 'other' } }),
    item(second, { author: null }), item(second, { author: '9001' }),
    item(second, { shareUrl: url(first) }),
    item(second, { shareUrl: 'https://www.tiktok.com/@other/video/' + second })]);
  assert.deepEqual(read([root]).map(post => post.id), [first]);
  assert.deepEqual(read([{ status_code: 0, recommendations: { itemList: [item()] } }]), []);
});

test('generic embedded JSON cannot opt into the captured response parser', () => {
  assert.deepEqual(read([], script(response())), []);
  assert.deepEqual(read([], script({ ...response(), __DEFAULT_SCOPE__: {} })), []);
});

test('TikTok captured responses are excluded when a DOM selector scope is requested', () => {
  const html = '<main></main><aside></aside>';
  for (const options of [{ includeSelectors: ['main'] }, { ignoreSelectors: ['aside'] },
    { includeSelectors: ['missing'] }, { ignoreSelectors: ['missing'] }]) {
    assert.deepEqual(read([response()], html, options), []);
  }
  assert.equal(read([response()], html, { includeSelectors: [], ignoreSelectors: [] }).length, 1);
});

test('TikTok captured responses require the same requested and final profile identity', () => {
  for (const pageUrl of ['https://www.tiktok.com/@other', 'https://x.com/creator', url(first),
    'https://tiktok.com.evil.example/@creator']) {
    assert.deepEqual(read([response()], '', { requestedUrl: profile }, pageUrl), []);
  }
  assert.deepEqual(read([response()], '', {}, 'https://x.com/creator'), []);
  assert.deepEqual(read([response()], '', {}, url(first)), []);
  assert.deepEqual(read([response()], '', { requestedUrl: profile }, 'https://tiktok.com/@creator/').map(post => post.id), [first]);
});

test('TikTok captured responses merge missing metadata and deduplicate existing DOM posts', () => {
  const html = `<a href="${url(first)}"></a>`;
  const posts = read([response(), response([item(), item(second)])], html);
  assert.deepEqual(posts.map(post => post.id), [first, second]);
  assert.equal(posts[0].source, 'link');
  assert.equal(posts[0].text, 'A captured post.');
  assert.equal(posts[0].publishedAt, '2024-01-01T00:00:00.000Z');
  assert.deepEqual(posts[0].media, [{ type: 'video', url: 'https://media.example.test/play.mp4' }]);
});

test('TikTok hydration and captured responses share a bounded traversal budget', () => {
  const items = offset => Array.from({ length: 6000 }, (_, index) =>
    item(String(7500000000000000000n + BigInt(offset + index))));
  const html = script({ __DEFAULT_SCOPE__: { 'webapp.user-post': { statusCode: 0, itemList: items(0) } } });
  const posts = read([response(items(6000))], html);
  assert.ok(posts.length > 6000, 'remaining budget can read captured response records');
  assert.ok(posts.length <= 10000, 'captured responses cannot reset the shared platform budget');
});
