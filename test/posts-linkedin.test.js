'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const api = require('../src');
const { postLinks } = require('../src/extract/posts');

const profile = 'https://www.linkedin.com/in/example';
const permalink = id => `https://www.linkedin.com/feed/update/urn:li:${id}/`;
const json = value => `<script type="application/json">${JSON.stringify(value)}</script>`;
// Authored normalized Voyager feed records; URNs are never used to guess an author's profile slug.
function update(id = 'activity:1001', author = profile) {
  return { $type: 'com.linkedin.voyager.feed.render.UpdateV2',
    entityUrn: `urn:li:fs_updateV2:(urn:li:${id},PROFILE_FEED,DEFAULT)`,
    updateMetadata: { urn: `urn:li:${id}` },
    actor: { navigationContext: { actionTarget: author } },
    commentary: { text: { text: 'A public LinkedIn post.' } }, createdAt: 1704067200000 };
}
const collection = elements => ({ data: { elements } });
const read = (value, url = profile) => postLinks(parseHTML(json(value)).document, url);

test('LinkedIn typed activity records expose commentary and normalized timestamps through one library capture', async () => {
  const requests = [];
  const result = await api.extractPosts(profile, {
    mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async url => { requests.push(url); return new Response(json(collection([update()])), { headers: { 'content-type': 'text/html' } }); },
  });
  assert.equal(result.type, 'posts'); assert.equal(result.posts, result.data);
  assert.deepEqual(result.data, [{
    url: permalink('activity:1001'), rawUrl: permalink('activity:1001'), platform: 'linkedin', id: 'activity:1001',
    author: 'in/example', text: 'A public LinkedIn post.', publishedAt: '2024-01-01T00:00:00.000Z',
    media: [], source: 'embedded-json',
  }]);
  assert.deepEqual(requests, [profile]);
});

test('LinkedIn resolves normalized included actor, commentary, metadata and owned image references', () => {
  const value = update();
  delete value.actor; delete value.commentary; delete value.updateMetadata;
  value['*actor'] = 'urn:li:actor:example'; value['*commentary'] = 'urn:li:commentary:1001';
  value['*updateMetadata'] = 'urn:li:metadata:1001'; value['*content'] = 'urn:li:content:1001';
  const wrapper = { $type: 'com.linkedin.voyager.feed.Update', entityUrn: 'urn:li:feed:1001',
    urn: 'urn:li:activity:1001', permalink: permalink('activity:1001'), '*value': value.entityUrn };
  const root = { data: { '*elements': [wrapper.entityUrn] }, included: [wrapper, value,
    { entityUrn: 'urn:li:actor:example', navigationContext: { actionTarget: profile },
      image: { url: 'https://media.example.test/avatar.jpg' } },
    { entityUrn: 'urn:li:commentary:1001', text: { text: 'Resolved commentary.' } },
    { entityUrn: 'urn:li:metadata:1001', urn: 'urn:li:activity:1001' },
    { entityUrn: 'urn:li:content:1001', $type: 'com.linkedin.voyager.feed.render.ImageComponent',
      image: { attributes: [{ vectorImage: { rootUrl: 'https://media.example.test/post-', artifacts: [
        { width: 100, height: 100, fileIdentifyingUrlPathSegment: 'small.jpg' },
        { width: 800, height: 800, fileIdentifyingUrlPathSegment: 'large.jpg' },
      ] } }] } },
  ] };
  const result = read(root);
  assert.equal(result.length, 1);
  assert.equal(result[0].text, 'Resolved commentary.');
  assert.deepEqual(result[0].media, [{ type: 'image', url: 'https://media.example.test/post-large.jpg' }]);
});

test('LinkedIn scopes company authors and keeps activity and ugcPost identities separate', () => {
  const company = 'https://www.linkedin.com/company/example';
  const root = collection([update(), update('activity:1002', company), update('ugcPost:1003', company)]);
  assert.deepEqual(read(root, company).map(value => value.id), ['activity:1002', 'ugcPost:1003']);
  assert.deepEqual(read(root, permalink('ugcPost:1003')).map(value => value.id), ['ugcPost:1003']);
  assert.deepEqual(read(root, 'https://www.linkedin.com/posts/example_topic-activity-1002-abc/').map(value => value.id), ['activity:1002']);
});

test('LinkedIn rejects reshares, draft records, sponsored content and recommendation branches', () => {
  const own = update(); own.relatedContent = collection([update('activity:1007')]);
  const shared = update('activity:1002'); shared.resharedUpdate = update('activity:1003');
  const draft = update('activity:1004'); draft.lifecycleState = 'DRAFT';
  const sponsored = update('activity:1005'); sponsored.isSponsored = true;
  const root = collection([own, shared, draft, sponsored]);
  root.recommendations = collection([update('activity:1006')]);
  assert.deepEqual(read(root).map(value => value.id), ['activity:1001']);
});

test('LinkedIn requires explicit typed records and matching declared activity and actor URLs', () => {
  const wrongActor = update('activity:1002', 'https://linkedin.com.evil.test/in/example');
  const wrongId = update('activity:1003'); wrongId.permalink = permalink('activity:9999');
  const wrongUrn = update('activity:1007'); wrongUrn.urn = 'urn:li:activity:9999';
  const invalidRelativeActor = update('activity:1008'); invalidRelativeActor.actor = { navigationUrl: 'in/example' };
  const untyped = update('activity:1004'); delete untyped.$type;
  const arbitrary = update('activity:1005');
  assert.deepEqual(read({ data: { arbitrary } }), []);
  assert.deepEqual(read(collection([wrongActor, wrongId, wrongUrn, invalidRelativeActor, untyped])), []);
  const withoutActor = update('activity:1006'); withoutActor.actor = { urn: 'urn:li:person:opaque' };
  assert.deepEqual(read(collection([withoutActor])), []);
  const direct = read(collection([withoutActor]), permalink('activity:1006'));
  assert.equal(direct[0].author, null);
});

test('LinkedIn resolves actor navigation URLs against the source rather than treating them as normalized author keys', () => {
  const invalid = update(); invalid.actor = { navigationUrl: 'in/example' };
  assert.deepEqual(read(collection([invalid]), profile), []);
  const valid = update(); valid.actor = { navigationUrl: '/in/example' };
  assert.equal(read(collection([valid]), profile)[0].author, 'in/example');
});

test('LinkedIn keeps relative or missing dates unknown and excludes unrelated avatar media', () => {
  const value = update(); value.createdAt = '3 hours ago';
  value.actor.image = { url: 'https://media.example.test/avatar.jpg' };
  value.content = { videoPlayMetadata: { playableStreams: [{ streamingLocations: [
    { url: 'https://user:secret@media.example.test/private.mp4' },
    { url: 'https://media.example.test/own.mp4' },
  ] }] } };
  const result = read(collection([value]));
  assert.equal(result[0].publishedAt, null);
  assert.deepEqual(result[0].media, [{ type: 'video', url: 'https://media.example.test/own.mp4' }]);
});
