'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const api = require('../src');
const { postLinks } = require('../src/extract/posts');

const profile = 'https://www.youtube.com/@creator';
const id = 'AbCdEfGhI_1';
const watch = `https://www.youtube.com/watch?v=${id}`;
const image = 'https://media.example.test/declared.jpg';
const video = 'https://media.example.test/declared.mp4';
const state = fields => ({ '@type': 'VideoObject', url: `https://youtu.be/${id}`, author: { url: profile }, ...fields });
const script = value => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
const read = html => postLinks(parseHTML(html).document, profile);

test('YouTube JSON-LD retains the declared reference, factual title/date and first safe thumbnail without requesting assets', async () => {
  const requests = [];
  const html = script(state({ name: 'Declared title', uploadDate: '2026-12-01T10:00:00-07:00',
    thumbnailUrl: [watch, 'https://media.example.test/not-an-image.mp4', image] }));
  const result = await api.extractPosts(profile, { mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async url => { requests.push(url); return new Response(html, { headers: { 'content-type': 'text/html' } }); },
  });
  assert.equal(result.posts, result.data);
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].url, watch);
  assert.equal(result.data[0].rawUrl, `https://youtu.be/${id}`);
  assert.equal(result.data[0].source, 'json-ld');
  assert.equal(result.data[0].text, 'Declared title');
  assert.equal(result.data[0].publishedAt, '2026-12-01T17:00:00.000Z');
  assert.deepEqual(result.data[0].media, [{ type: 'image', url: image }]);
  assert.deepEqual(requests, [`${profile}/videos`]);
});

test('YouTube JSON-LD distinguishes preview images from media files and keeps calendar-only dates unknown', () => {
  const unknown = read(script(state({ uploadDate: '2026-12-01', image: watch, video: { url: watch }, thumbnailUrl: video })))[0];
  assert.equal(unknown.publishedAt, null);
  assert.deepEqual(unknown.media, []);
  const playable = read(script(state({ image, thumbnailUrl: 'https://media.example.test/second.jpg', video: { contentUrl: video } })))[0];
  assert.deepEqual(playable.media, [{ type: 'video', url: video }]);
  assert.deepEqual(read(script(state({ author: { url: 'https://www.youtube.com/@other' } }))), []);
});

test('YouTube representative JSON-LD images yield to actual media in both discovery orders', () => {
  const dom = `<article><header><a rel="author" href="${profile}">Creator</a></header><a href="${watch}">Video</a>`
    + `<video src="${video}"></video></article>`;
  for (const field of ['image', 'thumbnailUrl']) {
    const json = script(state({ [field]: image }));
    for (const html of [json + dom, dom + json]) {
      const posts = read(html);
      assert.equal(posts.length, 1);
      assert.deepEqual(posts[0].media, [{ type: 'video', url: video }]);
      assert.ok(!Object.hasOwn(posts[0], 'mediaFallback'));
    }
  }
});
