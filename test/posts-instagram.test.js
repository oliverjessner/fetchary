'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const api = require('../src');
const { postLinks } = require('../src/extract/posts');

const profile = 'https://www.instagram.com/example/';
const permalink = (id, kind = 'p') => `https://www.instagram.com/${kind}/${id}/`;
const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/social/instagram-posts.html'), 'utf8');
const json = value => `<script type="application/json">${JSON.stringify(value)}</script>`;
const read = (html, url = profile, options = {}) => postLinks(parseHTML(html).document, url, options);
const legacy = (shortcode = 'AbC9', extra = {}) => ({ shortcode, owner: { username: 'example' }, ...extra });
const direct = node => json({ graphql: { shortcode_media: node } });
const timeline = nodes => json({ data: { xdt_api__v1__feed__user_timeline_graphql_connection: {
  edges: nodes.map(node => ({ node })),
} } });

test('Instagram public posts API reads profile data in one supplied HTML capture without media or post requests', async () => {
  const requests = [];
  const result = await api.extractPosts(profile, {
    mode: 'http', profileRotation: 'off', cacheTtlMs: 0, allowPrivateNetwork: true,
    fetch: async url => {
      requests.push(url);
      return new Response(fixture, { headers: { 'content-type': 'text/html' } });
    },
  });
  assert.equal(result.type, 'posts');
  assert.equal(result.posts, result.data);
  assert.deepEqual(result.data.map(post => post.id), ['AbC9', 'Gallery_2', 'NoOwner']);
  assert.deepEqual(result.data[0], {
    url: permalink('AbC9'), rawUrl: permalink('AbC9'), platform: 'instagram', id: 'AbC9', author: 'example',
    text: 'A profile photo.\nWith another line.', publishedAt: '2024-01-01T00:00:00.000Z',
    media: [{ type: 'image', url: 'https://media.example.test/photo.jpg' }], source: 'embedded-json',
  });
  assert.deepEqual(requests, [profile]);
});

test('Instagram carousel children supply media without becoming separate posts or returning video posters', () => {
  const result = read(fixture);
  assert.deepEqual(result[1].media, [
    { type: 'image', url: 'https://media.example.test/gallery.jpg' },
    { type: 'video', url: 'https://media.example.test/clip.mp4' },
  ]);
  assert.equal(result.some(post => post.id === 'NotASeparatePost'), false);
  assert.equal(result[2].author, 'example', 'named owner timeline proves its otherwise missing author');
});

test('Instagram modern timeline nodes retain proven users, captions, timestamps and reels', () => {
  const result = read(timeline([
    { code: 'Reel_1', user: { username: 'EXAMPLE' }, product_type: 'clips', caption: { text: 'A reel.' },
      taken_at: 1704153600, video_versions: [
        { url: 'https://media.example.test/small.mp4', width: 100, height: 100 },
        { url: 'https://media.example.test/large.mp4', width: 1920, height: 1080 },
      ] },
    { code: 'Carousel', user: { username: 'example' }, carousel_media: [
      { image_versions2: { candidates: [{ url: 'https://media.example.test/one.jpg' }] } },
      { video_versions: [{ url: 'https://media.example.test/two.mp4' }] },
    ] },
    { code: 'Other', user: { username: 'other' } },
  ]));
  assert.deepEqual(result.map(post => post.id), ['Reel_1', 'Carousel']);
  assert.equal(result[0].url, permalink('Reel_1', 'reel'));
  assert.equal(result[0].author, 'example');
  assert.equal(result[0].text, 'A reel.');
  assert.equal(result[0].publishedAt, '2024-01-02T00:00:00.000Z');
  assert.deepEqual(result[0].media, [{ type: 'video', url: 'https://media.example.test/large.mp4' }]);
  assert.equal(result[1].media.length, 2);
});

test('Instagram direct-media roots retain shortcode case and filter the requested post identity', () => {
  const html = direct(legacy('AbC9', { caption: { text: 'Upper case.' } }))
    + json({ data: { xdt_shortcode_media: legacy('abc9', { caption: { text: 'Other case.' } }) } });
  assert.deepEqual(read(html, permalink('AbC9')).map(post => post.id), ['AbC9']);
  assert.deepEqual(read(html, permalink('abc9')).map(post => post.id), ['abc9']);
  assert.deepEqual(read(html, permalink('Missing')), []);
  assert.equal(read(direct(legacy('AbC9')), permalink('AbC9', 'reel'))[0].url, permalink('AbC9', 'reel'));
});

test('Instagram accepts current named Polaris media/ordered timelines without attributing unknown users to a profile', () => {
  const html = json({ data: { xig_polaris_media: { if_not_gated_logged_out: {
    code: 'Polaris', user: { username: 'example' }, caption: { text: 'Current media.' }, taken_at: 1704067200,
  } } } }) + json({ data: { node: { username: 'example', polaris_ordered_timeline_connection: {
    edges: [{ node: { code: 'Ordered' } }],
  } } } });
  assert.deepEqual(read(html).map(post => post.id), ['Polaris', 'Ordered']);
  const unknown = direct({ shortcode: 'Unknown', caption: { text: 'Known post, unknown author.' } });
  assert.deepEqual(read(unknown), []);
  const result = read(unknown, permalink('Unknown'));
  assert.equal(result[0].author, null);
  assert.equal(result[0].text, 'Known post, unknown author.');
});

test('Instagram never inherits the requested profile as an unproven author after redirects', () => {
  const html = timeline([{ code: 'Other', user: { username: 'other' } }, { code: 'Unknown' }]);
  assert.deepEqual(read(html, 'https://www.instagram.com/other/', { requestedUrl: profile }), []);
  assert.deepEqual(read(html, 'https://www.instagram.com/other/'), [{
    url: permalink('Other'), rawUrl: permalink('Other'), platform: 'instagram', id: 'Other', author: 'other',
    text: null, publishedAt: null, media: [], source: 'embedded-json',
  }]);
});

test('Instagram ignores recommendations, tagged/saved media and arbitrary post-shaped JSON', () => {
  const ownTimeline = { username: 'example', edge_owner_to_timeline_media: { edges: [{ node: legacy('Recommendation') }] } };
  const html = json({ recommendations: { user: ownTimeline }, relatedPosts: { shortcode_media: legacy('Related') },
    suggested_users: [{ user: ownTimeline }],
    graphql: { user: { username: 'example', edge_user_to_photos_of_you: { edges: [{ node: legacy('Tagged') }] },
      edge_saved_media: { edges: [{ node: legacy('Saved') }] } } },
    arbitrary: legacy('NotAContainer'), posts: [legacy('NotAProfileTimeline')],
  });
  assert.deepEqual(read(html), []);
});

test('Instagram rejects conflicting authors, shortcodes and mismatched or unsafe declared permalinks', () => {
  for (const node of [
    legacy('AbC9', { user: { username: 'other' } }),
    legacy('AbC9', { code: 'Different' }),
    legacy('AbC9', { permalink: permalink('Other') }),
    legacy('AbC9', { permalink: 'https://example.test/p/AbC9/' }),
    legacy('AbC9', { permalink: 'https://user:secret@www.instagram.com/p/AbC9/' }),
    legacy('AbC9', { permalink: 'javascript:alert(1)' }),
  ]) assert.deepEqual(read(direct(node)), []);
});

test('Instagram preserves unknown metadata and rejects relative dates and unsafe media URLs', () => {
  const result = read(direct(legacy('NoData', { taken_at_timestamp: 'yesterday',
    caption: { text: 123 }, edge_media_to_caption: { edges: [] },
    display_url: 'data:image/png;base64,abc', video_url: 'https://user:secret@media.example.test/private.mp4',
  })));
  assert.equal(result[0].text, null);
  assert.equal(result[0].publishedAt, null);
  assert.deepEqual(result[0].media, []);
  assert.deepEqual(read('<script type="application/json">{malformed}</script>'), []);
  assert.deepEqual(read(direct({ id: '12345', owner: { username: 'example' } })), []);
});

test('Instagram declared reel links and embedded metadata merge without duplicate media or reordered posts', () => {
  const html = '<a href="https://instagram.com/reel/AbC9/?ref=x">Reel</a>'
    + direct(legacy('AbC9', { permalink: 'https://www.instagram.com/reel/AbC9/',
      caption: { text: 'Enriched.' }, video_url: 'https://media.example.test/clip.mp4' }))
    + direct(legacy('Other', { caption: { text: 'Next.' } }));
  const result = read(html);
  assert.deepEqual(result.map(post => post.id), ['AbC9', 'Other']);
  assert.equal(result[0].url, permalink('AbC9', 'reel'));
  assert.equal(result[0].text, 'Enriched.');
  assert.equal(result[0].author, 'example');
  assert.deepEqual(result[0].media, [{ type: 'video', url: 'https://media.example.test/clip.mp4' }]);
});

test('Instagram p/reel aliases for one shortcode retain the same DOM author and metadata', () => {
  const html = '<article><header><a rel="author" href="/example/">Example</a></header>'
    + '<a href="/p/AbC9/"><time datetime="2024-01-02T03:04:05Z">Date</time></a>'
    + '<a href="/reel/AbC9/"><time datetime="2024-01-02T03:04:05Z">Same date</time></a>'
    + '<div data-testid="post-caption">One post through two permalink paths.</div>'
    + '<figure><img src="https://media.example.test/photo.jpg"></figure></article>';
  const result = read(html);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'AbC9');
  assert.equal(result[0].url, permalink('AbC9'));
  assert.equal(result[0].author, 'example');
  assert.equal(result[0].text, 'One post through two permalink paths.');
  assert.equal(result[0].publishedAt, '2024-01-02T03:04:05.000Z');
  assert.deepEqual(result[0].media, [{ type: 'image', url: 'https://media.example.test/photo.jpg' }]);
});

test('Instagram DOM author hrefs prove ownership only after relative URL resolution', () => {
  const html = href => `<article><header><a rel="author" href="${href}">Example</a></header>`
    + '<a href="/p/Relative/">Post</a><p>A scoped caption.</p></article>';
  assert.deepEqual(read(html('example')), [], 'this resolves below /example/, not to the profile');
  for (const href of ['/example/', '../example/', '//www.instagram.com/example/']) {
    const result = read(html(href));
    assert.equal(result.length, 1, href);
    assert.equal(result[0].author, 'example', href);
    assert.equal(result[0].text, 'A scoped caption.', href);
  }
});

test('Instagram JSON sources honor include/ignore scopes and quoted or hidden source containers', () => {
  const html = `<main>${direct(legacy('Inside'))}<aside>${direct(legacy('Ignored'))}</aside></main>`
    + direct(legacy('Outside')) + `<blockquote>${direct(legacy('Quoted'))}</blockquote>`
    + `<div hidden>${direct(legacy('Hidden'))}</div>`;
  assert.deepEqual(read(html, profile, { includeSelectors: ['main'], ignoreSelectors: ['aside'] }).map(post => post.id), ['Inside']);
  assert.deepEqual(read(html).map(post => post.id), ['Inside', 'Ignored', 'Outside']);
});

test('real Instagram ordered timeline exposes declared previews while date-only alt text leaves timestamps unknown', async () => {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures/social/instagram-ordered-timeline-real-2026-12-06.html'), 'utf8');
  const requests = [];
  const result = await api.extractPosts('https://www.instagram.com/oliverjessner', {
    mode: 'http', profileRotation: 'off', cacheTtlMs: 0, allowPrivateNetwork: true,
    fetch: async url => {
      requests.push(url);
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
  });
  assert.deepEqual(result.data.map(post => post.id), ['DIlxZqqtvpT', 'DPELy-1iGf-']);
  assert.equal(result.posts, result.data);
  for (const post of result.data) {
    assert.equal(post.author, 'oliverjessner');
    assert.equal(typeof post.text, 'string');
    assert.equal(post.publishedAt, null, 'calendar dates in alt text do not establish an absolute publication timestamp');
    assert.deepEqual(post.media, [{ type: 'image', url: `https://media.example.test/instagram/${post.id}.jpg` }]);
  }
  assert.deepEqual(requests, ['https://www.instagram.com/oliverjessner']);
});

test('Instagram preview fallback never adds a poster beside actual video or carousel attachments', () => {
  const result = read(direct(legacy('Video', { video_url: 'https://media.example.test/actual.mp4',
    display_uri: 'https://media.example.test/poster.jpg' }))
    + direct(legacy('Carousel', { display_uri: 'https://media.example.test/parent-preview.jpg',
      carousel_media: [{ image_versions2: { candidates: [{ url: 'https://media.example.test/actual.jpg' }] } }],
    })) + direct(legacy('Photo', { display_url: 'https://media.example.test/photo.jpg',
      display_uri: 'https://media.example.test/photo-preview.jpg' }))
    + direct(legacy('UnsafePreview', { display_uri: 'https://user:secret@media.example.test/private.jpg' })));
  assert.deepEqual(result[0].media, [{ type: 'video', url: 'https://media.example.test/actual.mp4' }]);
  assert.deepEqual(result[1].media, [{ type: 'image', url: 'https://media.example.test/actual.jpg' }]);
  assert.deepEqual(result[2].media, [{ type: 'image', url: 'https://media.example.test/photo.jpg' }]);
  assert.deepEqual(result[3].media, []);
});
