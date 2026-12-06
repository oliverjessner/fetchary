'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const { postLinks } = require('../src/extract/posts');

const profile = 'https://www.threads.com/@example';
const permalink = id => `https://www.threads.com/@example/post/${id}`;
const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/social/threads-posts.html'), 'utf8');
const read = (html, url = profile, options = {}) => postLinks(parseHTML(html).document, url, options);
const json = value => `<script type="application/json">${JSON.stringify(value)}</script>`;
const embedded = (post, extra = {}) => json({ data: { mediaData: { edges: [{ node: { thread_items: [{ post }] } }] }, ...extra } });
const post = (code = 'AbC9', extra = {}) => ({ code, user: { username: 'example' }, ...extra });
const article = (code, body = '', attributes = '') => `<article ${attributes}><a href="/@example/post/${code}"><time datetime="2024-01-02T03:04:05Z">2d</time></a>${body}</article>`;

test('Threads reads explicit Relay thread items, keeping text, exact timestamps and post media', () => {
  const result = read(fixture);
  assert.deepEqual(result.map(item => item.id), ['AbC9', 'Photos_2', 'abc9']);
  assert.deepEqual(result[0], {
    url: permalink('AbC9'), rawUrl: permalink('AbC9'), platform: 'threads', id: 'AbC9', author: 'example',
    text: 'A short post.\nWith a second line.', publishedAt: '2024-01-01T00:00:00.000Z',
    media: [{ type: 'image', url: 'https://media.example.test/photo.jpg' }], source: 'embedded-json',
  });
  assert.deepEqual(result[1].media, [
    { type: 'image', url: 'https://media.example.test/gallery.jpg' },
    { type: 'video', url: 'https://media.example.test/clip.mp4' },
  ]);
  assert.equal(result[1].publishedAt, null);
});

test('Threads filters the requested profile and accepts both public domain aliases', () => {
  assert.deepEqual(read(fixture, 'https://threads.net/@EXAMPLE').map(item => item.id), ['AbC9', 'Photos_2', 'abc9']);
  assert.deepEqual(read(fixture, 'https://threads.com/@other').map(item => item.id), ['OtherPost']);
  assert.deepEqual(read(fixture, 'https://threads.com/@absent'), []);
});

test('Threads reads the legacy mediaData.threads container without treating raw post-like objects as posts', () => {
  const result = read(json({ data: { mediaData: { threads: [
    { thread_items: [{ post: post('Legacy', { caption: { text: 'A legacy thread item.' } }) }] },
    post('Unscoped'),
  ] } } }));
  assert.deepEqual(result.map(item => item.id), ['Legacy']);
  assert.equal(result[0].text, 'A legacy thread item.');
});

test('Threads direct-post extraction keeps the exact author and case-sensitive shortcode', () => {
  assert.deepEqual(read(fixture, 'https://threads.net/@example/post/AbC9?x=1#fragment').map(item => item.id), ['AbC9']);
  assert.deepEqual(read(fixture, permalink('abc9')).map(item => item.id), ['abc9']);
  assert.deepEqual(read(fixture, 'https://threads.com/@other/post/AbC9'), []);
});

test('Threads target filtering retains the requested identity across a profile or post redirect', () => {
  const html = embedded(post('OtherPost', { user: { username: 'other' } }));
  assert.deepEqual(read(html, 'https://threads.com/@other', { requestedUrl: profile }), []);
  assert.deepEqual(read(html, 'https://threads.com/@other/post/OtherPost', { requestedUrl: permalink('OtherPost') }), []);
});

test('Threads ignores same-author recommendations, separate replies, quoted/reposted branches and arbitrary post-shaped JSON', () => {
  const value = { thread_items: [{ post: post('OwnPost') }] };
  const branches = Object.fromEntries(['relatedPosts', 'related_posts', 'recommendation', 'recommendations',
    'direct_replies', 'replies', 'quoted_post', 'reposted_post'].map(key => [key, value]));
  assert.deepEqual(read(json({ data: branches })), []);
  assert.deepEqual(read(embedded(post('ExplicitReply', { text_post_app_info: { is_reply: true } }))), []);
  assert.deepEqual(read(json({ data: { code: 'Fake', user: { username: 'example' }, caption: { text: 'No thread item.' } } })), []);
  assert.equal(read(fixture).some(item => /Recommendation|Reply|Quote/.test(item.id)), false);
});

test('Threads post links on a generic webpage normalize aliases without changing shortcode case', () => {
  const result = read('<a href="https://threads.net/@Example/post/AbC9?ref=x#part">One</a>'
    + '<a href="https://www.threads.com/@example/post/AbC9">Duplicate</a>'
    + '<a href="https://threads.com/@example/post/abc9">Other case</a>', 'https://example.test/');
  assert.deepEqual(result.map(item => item.url), [permalink('AbC9'), permalink('abc9')]);
  assert.equal(result[0].rawUrl, 'https://threads.net/@Example/post/AbC9?ref=x#part');
  assert.equal(result[0].author, 'example');
  assert.equal(result[0].text, null);
  assert.equal(result[0].publishedAt, null);
  assert.deepEqual(result[0].media, []);
});

test('Threads merges duplicate link/JSON information in discovery order without sorting posts', () => {
  const html = '<a href="/@example/post/Older?ref=x">Older</a>' + embedded(post('Newer', { taken_at: 1704153600 }))
    + embedded(post('Older', { caption: { text: 'Enriched from the same post.' }, taken_at: 1704067200,
      image_versions2: { candidates: [{ url: 'https://media.example.test/image.jpg' }] } }));
  const result = read(html);
  assert.deepEqual(result.map(item => item.id), ['Older', 'Newer']);
  assert.equal(result[0].rawUrl, '/@example/post/Older?ref=x');
  assert.equal(result[0].source, 'link');
  assert.equal(result[0].text, 'Enriched from the same post.');
  assert.equal(result[0].publishedAt, '2024-01-01T00:00:00.000Z');
  assert.equal(result[0].media.length, 1);
});

test('Threads enriches an unambiguous article with its own text, time and media while omitting quoted content and avatars', () => {
  const html = article('AbC9', '<a href="/@example"><img src="https://media.example.test/avatar.jpg"></a>'
    + '<div data-post-text>Own text <a href="https://example.test">with a link</a>'
    + '<button>Like</button><span hidden>Hidden text</span><span style="display:none">Invisible text</span><blockquote>Quoted text</blockquote></div>'
    + '<figure><img src="https://media.example.test/photo.jpg"></figure>'
    + '<video><source src="https://media.example.test/video.mp4"></video>'
    + '<blockquote><a href="/@other/post/OtherPost">Other post</a></blockquote>');
  const result = read(html);
  assert.equal(result.length, 1);
  assert.equal(result[0].text, 'Own text with a link');
  assert.equal(result[0].publishedAt, '2024-01-02T03:04:05.000Z');
  assert.deepEqual(result[0].media, [
    { type: 'image', url: 'https://media.example.test/photo.jpg' },
    { type: 'video', url: 'https://media.example.test/video.mp4' },
  ]);
});

test('Threads leaves ambiguous containers and relative dates unenriched', () => {
  const result = read('<article><a href="/@example/post/One">One</a><a href="/@example/post/Two">Two</a>'
    + '<p>Whose text?</p><time datetime="2024-01-01T00:00:00Z">Date</time></article>');
  assert.deepEqual(result.map(item => [item.id, item.text, item.publishedAt, item.media]), [
    ['One', null, null, []], ['Two', null, null, []],
  ]);
  const relative = read(article('Relative', '<p>Post</p>').replace('2024-01-02T03:04:05Z', '2 hours ago'));
  assert.equal(relative[0].publishedAt, null);
});

test('Threads discovery respects first include roots and ignored source elements', () => {
  const html = '<a href="/@example/post/Outside">Outside</a><main>'
    + article('Inside', '<p>Visible <span class="omit">ignored words</span></p>')
    + `<aside>${article('Ignored')}</aside>` + embedded(post('EmbeddedInside')) + '</main>'
    + `<main>${article('SecondMain')}</main>` + embedded(post('EmbeddedOutside'));
  const result = read(html, profile, { includeSelectors: ['main'], ignoreSelectors: ['aside', '.omit'] });
  assert.deepEqual(result.map(item => item.id), ['Inside', 'EmbeddedInside']);
  assert.equal(result[0].text, 'Visible');
  assert.deepEqual(read(html, profile, { includeSelectors: ['missing'] }), []);
  assert.deepEqual(read(html, profile, { includeSelectors: ['main'], ignoreSelectors: ['main'] }), []);
});

test('Threads removes ignored text using original article ancestry and visibility', () => {
  const result = read(article('ScopedText', '<p>Visible <span class="omit">ignored words</span>'
    + '<span style="display:none">hidden words</span><span style="visibility:hidden">invisible words</span></p>'),
  profile, { ignoreSelectors: ['article .omit'] });
  assert.equal(result[0].text, 'Visible');
});

test('Threads ignores JSON sources nested inside quoted or reposted DOM containers', () => {
  const html = `<blockquote>${embedded(post('Quoted'))}</blockquote>`
    + `<div data-quoted-post>${embedded(post('QuotedByAttribute'))}</div>`
    + `<div data-reposted-post>${embedded(post('Reposted'))}</div>`;
  assert.deepEqual(read(html), []);
});

test('Threads excludes inert links, unsafe URLs and unrelated social platforms without evaluating scripts', () => {
  const html = '<a href="https://threads.com.evil.test/@example/post/Spoof">Spoof</a>'
    + '<a href="https://user:password@threads.com/@example/post/Credentials">Credentials</a>'
    + '<a href="javascript:alert(1)">Unsafe</a><a href="/@example">Profile</a>'
    + '<a href="https://youtube.com/watch?v=abc">Other platform</a>'
    + '<template><a href="/@example/post/Template">Template</a></template>'
    + '<div hidden><a href="/@example/post/Hidden">Hidden</a></div>'
    + '<div inert><a href="/@example/post/Inert">Inert</a></div>'
    + '<script>throw new Error("must never run");</script><script type="application/json">{malformed}</script>'
    + `<div hidden>${embedded(post('HiddenJson'))}</div>`;
  assert.deepEqual(read(html), []);
});

test('Threads JSON-LD reads only identified SocialMediaPosting metadata and checks the declared author', () => {
  const value = { '@context': 'https://schema.org', '@type': 'SocialMediaPosting',
    url: 'https://threads.net/@example/post/LdPost', author: { '@type': 'Person', url: profile },
    articleBody: 'Structured post text.', datePublished: '2024-01-02T04:04:05+01:00',
    image: { contentUrl: 'https://media.example.test/structured.jpg' },
    video: { contentUrl: 'https://media.example.test/structured.mp4' },
  };
  const ld = object => `<script type="application/ld+json">${JSON.stringify(object)}</script>`;
  const result = read(ld({ '@graph': [value] }));
  assert.equal(result[0].url, permalink('LdPost'));
  assert.equal(result[0].text, 'Structured post text.');
  assert.equal(result[0].publishedAt, '2024-01-02T03:04:05.000Z');
  assert.equal(result[0].source, 'json-ld');
  assert.equal(result[0].media.length, 2);
  assert.deepEqual(read(ld({ ...value, author: { url: 'https://threads.com/@other' } })), []);
  assert.deepEqual(read(ld({ ...value, '@type': 'Article' })), []);
  assert.deepEqual(read(ld({ ...value, url: 'https://example.test/article' })), []);
});

test('Threads rejects mismatched embedded permalinks and retains unknown fields as null', () => {
  assert.deepEqual(read(embedded(post('AbC9', { permalink: 'https://threads.com/@other/post/AbC9' }))), []);
  assert.deepEqual(read(embedded(post('AbC9', { permalink: permalink('Different') }))), []);
  const result = read(embedded(post('Empty')));
  assert.equal(result[0].text, null);
  assert.equal(result[0].publishedAt, null);
  assert.deepEqual(result[0].media, []);
});

test('Threads keeps only reliable timestamps and HTTP media candidates', () => {
  for (const invalid of [-1, '1704067200', 'yesterday', '2024-02-31T00:00:00Z', '2024-01-01T00:00:00']) {
    const result = read(embedded(post('BadDate', { taken_at: invalid })));
    assert.equal(result[0].publishedAt, null, String(invalid));
  }
  const result = read(embedded(post('Media', { taken_at: 0,
    carousel_media: [
      { image_versions2: { candidates: [{ url: 'data:image/png;base64,abc' }, { url: 'https://media.example.test/safe.jpg' }] } },
      { video_versions: [{ url: 'https://user:secret@media.example.test/private.mp4' }] },
    ],
  })));
  assert.equal(result[0].publishedAt, '1970-01-01T00:00:00.000Z');
  assert.deepEqual(result[0].media, [{ type: 'image', url: 'https://media.example.test/safe.jpg' }]);
});
