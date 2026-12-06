'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const api = require('../src');
const { postLinks } = require('../src/extract/posts');

const profile = 'https://www.instagram.com/example/';
const preview = 'https://media.example.test/preview.jpg';
const photo = 'https://media.example.test/photo.jpg';
const video = 'https://media.example.test/video.mp4';
const node = fields => ({ shortcode: 'SamePost', owner: { username: 'example' }, ...fields });
const source = value => `<script type="application/json">${JSON.stringify({ graphql: { shortcode_media: value } })}</script>`;
const read = values => postLinks(parseHTML(values.map(source).join('')).document, profile);

function exactMedia(result, media) {
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].media, media);
  assert.ok(!Object.hasOwn(result[0], 'mediaFallback'));
  assert.ok(result[0].media.every(item => Object.keys(item).sort().join(',') === 'type,url'));
}

test('Instagram preview-only and actual video aliases merge to one attachment in either discovery order', async () => {
  const fallback = node({ permalink: 'https://www.instagram.com/p/SamePost/', display_uri: preview });
  const actual = node({ permalink: 'https://www.instagram.com/reel/SamePost/', video_url: video });
  for (const values of [[fallback, actual], [actual, fallback]]) {
    const requests = [];
    const result = await api.extractPosts(profile, {
      mode: 'http', profileRotation: 'off', cacheTtlMs: 0, allowPrivateNetwork: true,
      fetch: async url => { requests.push(url); return new Response(values.map(source).join(''), { headers: { 'content-type': 'text/html' } }); },
    });
    assert.equal(result.posts, result.data);
    exactMedia(result.data, [{ type: 'video', url: video }]);
    assert.deepEqual(requests, [profile]);
  }
});

test('Instagram full photos replace declared previews without counting two versions as separate images', () => {
  const fallback = node({ display_uri: preview });
  const actual = node({ display_url: photo });
  for (const values of [[fallback, actual], [actual, fallback]]) exactMedia(read(values), [{ type: 'image', url: photo }]);
});

test('Instagram actual carousel attachments supersede the parent preview in either discovery order', () => {
  const fallback = node({ display_uri: preview });
  const actual = node({ carousel_media: [
    { image_versions2: { candidates: [{ url: photo }] } },
    { video_versions: [{ url: video }] },
  ] });
  for (const values of [[fallback, actual], [actual, fallback]]) exactMedia(read(values), [
    { type: 'image', url: photo }, { type: 'video', url: video },
  ]);
});

test('Instagram unsafe or missing actual media cannot erase a safe declared preview', () => {
  const fallback = node({ display_uri: preview });
  for (const actual of [node({ video_url: 'https://user:secret@media.example.test/private.mp4' }),
    node({ display_url: 'javascript:alert(1)' }), node({ carousel_media: [{ display_url: 'data:image/png;base64,abc' }] }), node({})]) {
    for (const values of [[fallback, actual], [actual, fallback]]) exactMedia(read(values), [{ type: 'image', url: preview }]);
  }
});

test('Instagram duplicate previews do not inflate media counts and ordinary actual-media unions remain unchanged', () => {
  exactMedia(read([node({ display_uri: preview }), node({ display_uri: 'https://media.example.test/other-preview.jpg' }),
    node({ display_uri: preview })]), [{ type: 'image', url: preview }]);
  exactMedia(read([node({ display_url: photo }), node({ display_url: 'https://media.example.test/second.jpg' }),
    node({ display_uri: preview })]), [
    { type: 'image', url: photo }, { type: 'image', url: 'https://media.example.test/second.jpg' },
  ]);
});

test('Instagram preview fields never classify explicit video resources or unsafe URLs as images', () => {
  for (const display_uri of ['https://media.example.test/video.mp4', 'https://media.example.test/VIDEO.webm?token=authored',
    'https://media.example.test/clip%2Emp4', 'https://media.example.test/stream.m3u8',
    'https://user:secret@media.example.test/private.jpg', 'javascript:alert(1)']) {
    exactMedia(read([node({ display_uri })]), []);
  }
});
