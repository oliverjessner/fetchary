'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const api = require('../src');
const { postLinks } = require('../src/extract/posts');

const profile = 'https://x.com/example';
const permalink = id => `${profile}/status/${id}`;
const json = value => `<script type="application/json">${JSON.stringify(value)}</script>`;
// Authored values in the GraphQL timeline shape; no account or timeline request is made.
function tweet(id = '1001', author = 'Example') {
  return { __typename: 'Tweet', rest_id: id,
    core: { user_results: { result: { rest_id: '42', legacy: { screen_name: author } } } },
    legacy: { id_str: id, user_id_str: '42', full_text: 'A public X post.', created_at: 'Mon Jan 01 00:00:00 +0000 2024' } };
}
function entry(value) {
  const actual = value.__typename === 'TweetWithVisibilityResults' ? value.tweet : value;
  return { entryId: `tweet-${actual.rest_id}`, content: { entryType: 'TimelineTimelineItem',
    itemContent: { itemType: 'TimelineTweet', tweet_results: { result: value } } } };
}
const timeline = entries => ({ data: { user: { result: { timeline_v2: { timeline: {
  instructions: [{ type: 'TimelineAddEntries', entries }],
} } } } } });
const read = (value, url = profile) => postLinks(parseHTML(json(value)).document, url);
const capturedProfile = 'https://x.com/oliverjessner';
const captured = fs.readFileSync(path.join(__dirname, 'fixtures/social/x-profile-oliverjessner-captured.html'), 'utf8');

test('X GraphQL timeline posts expose own text, timestamps and media through one library capture', async () => {
  const value = tweet();
  value.legacy.extended_entities = { media: [
    { type: 'photo', media_url_https: 'https://media.example.test/photo.jpg' },
    { type: 'video', video_info: { variants: [
      { content_type: 'video/mp4', bitrate: 128, url: 'https://media.example.test/small.mp4' },
      { content_type: 'video/mp4', bitrate: 512, url: 'https://media.example.test/large.mp4' },
    ] } },
  ] };
  const requests = [];
  const result = await api.extractPosts(profile, {
    mode: 'http', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async url => { requests.push(url); return new Response(json(timeline([entry(value)])), { headers: { 'content-type': 'text/html' } }); },
  });
  assert.equal(result.type, 'posts');
  assert.equal(result.posts, result.data);
  assert.equal(result.data.length, 1);
  assert.deepEqual(result.data[0], {
    url: permalink('1001'), rawUrl: permalink('1001'), platform: 'x', id: '1001', author: 'example',
    text: 'A public X post.', publishedAt: '2024-01-01T00:00:00.000Z',
    media: [{ type: 'image', url: 'https://media.example.test/photo.jpg' }, { type: 'video', url: 'https://media.example.test/large.mp4' }], source: 'embedded-json',
  });
  assert.deepEqual(requests, [profile]);
});

test('X keeps long note text, current screen names and visibility wrappers without extracting quoted tweets', () => {
  const value = tweet();
  value.core.user_results.result.core = { screen_name: 'EXAMPLE' };
  value.note_tweet = { note_tweet_results: { result: { text: 'The complete long post.' } } };
  value.quoted_status_result = { result: tweet('1002') };
  const result = read(timeline([entry({ __typename: 'TweetWithVisibilityResults', tweet: value })]));
  assert.equal(result.length, 1);
  assert.equal(result[0].text, 'The complete long post.');
  assert.equal(result[0].author, 'example');
  value.note_tweet.note_tweet_results.result.text = ' \n ';
  assert.equal(read(timeline([entry(value)]))[0].text, 'A public X post.');
});

test('X profile conversation modules read root posts through items.item.itemContent while excluding flagged entries', () => {
  // The primary gallery-dl timeline parser expands profile-conversation content.items,
  // then reads each item's item.itemContent.tweet_results.result. Values here are authored.
  const moduleEntry = value => ({ entryId: `profile-conversation-1001-tweet-${value.rest_id}`, item: entry(value).content });
  const reply = tweet('1002'); reply.legacy.in_reply_to_status_id_str = '1001';
  const retweet = tweet('1003'); retweet.legacy.retweeted_status_result = { result: tweet('1004') };
  const promoted = moduleEntry(tweet('1005')); promoted.item.itemContent.promotedMetadata = { advertiser: 'example' };
  const wrongId = moduleEntry(tweet('1007')); wrongId.entryId = 'profile-conversation-1001-tweet-9999';
  const result = read(timeline([{ entryId: 'profile-conversation-1001', content: {
    entryType: 'TimelineTimelineModule', displayType: 'VerticalConversation', items: [
      moduleEntry(tweet()), moduleEntry(reply), moduleEntry(retweet), promoted, moduleEntry(tweet('1006', 'other')), wrongId,
    ],
  } }]));
  assert.deepEqual(result.map(value => value.id), ['1001']);
  assert.equal(result[0].text, 'A public X post.');
});

test('X supports explicitly identified TimelineAddToModule entries without treating arbitrary modules as feeds', () => {
  const root = timeline([]);
  root.data.user.result.timeline_v2.timeline.instructions = [{ type: 'TimelineAddToModule', moduleEntryId: 'profile-conversation-2001',
    moduleItems: [{ entryId: 'profile-conversation-2001-tweet-2001', item: entry(tweet('2001')).content }] }];
  assert.deepEqual(read(root).map(value => value.id), ['2001']);
  root.data.user.result.timeline_v2.timeline.instructions[0].moduleEntryId = 'who-to-follow-2001';
  assert.deepEqual(read(root), []);
});

test('X excludes replies, retweets, promoted items and recommendation branches', () => {
  const reply = tweet('1002'); reply.legacy.in_reply_to_status_id_str = '1000';
  const retweet = tweet('1003'); retweet.legacy.retweeted_status_result = { result: tweet('1004') };
  const sponsored = entry(tweet('1005')); sponsored.content.itemContent.promotedMetadata = { advertiser: 'example' };
  const recommended = entry(tweet('1006')); recommended.content.itemContent.socialContext = { contextType: 'Like' };
  const root = timeline([entry(tweet()), entry(reply), entry(retweet), sponsored, recommended]);
  root.recommendations = timeline([entry(tweet('1007'))]);
  assert.deepEqual(read(root).map(value => value.id), ['1001']);
});

test('X requires a recognized timeline item and matching numeric post and author identities', () => {
  const wrongAuthor = tweet('1002', 'other');
  const wrongUser = tweet('1003'); wrongUser.legacy.user_id_str = 'other-id';
  const mismatchedId = tweet('1004'); mismatchedId.legacy.id_str = '1005';
  const wrongEntry = entry(tweet('1006')); wrongEntry.entryId = 'tweet-1007';
  const wrongUrl = tweet('1008'); wrongUrl.permalink = 'https://x.com/other/status/1008';
  const root = timeline([entry(wrongAuthor), entry(wrongUser), entry(mismatchedId), wrongEntry, entry(wrongUrl)]);
  assert.deepEqual(read(root), []);
  assert.deepEqual(read({ arbitrary: tweet() }), []);
  assert.deepEqual(read({ data: { instructions: [{ type: 'Unrelated', entries: [entry(tweet())] }] } }), []);
  assert.deepEqual(read({ data: { instructions: [{ type: 'TimelineAddEntries', entries: {} }] } }), []);
});

test('X filters direct status and profile aliases and retains unavailable dates as null', () => {
  const value = tweet('1002'); value.legacy.created_at = 'yesterday';
  const root = timeline([entry(tweet()), entry(value)]);
  assert.deepEqual(read(root, 'https://twitter.com/EXAMPLE/status/1002').map(item => item.id), ['1002']);
  assert.equal(read(root, 'https://twitter.com/EXAMPLE')[1].publishedAt, null);
  assert.deepEqual(read(root, 'https://x.com/other/status/1002'), []);
  assert.deepEqual(read({ data: { tweetResult: { result: value } } }, permalink('1002')).map(item => item.id), ['1002']);
  assert.deepEqual(read({ data: { tweetResult: { result: value } } }), []);
  value.legacy.created_at = 'Wed Feb 31 00:00:00 +0000 2024';
  assert.equal(read(timeline([entry(value)]))[0].publishedAt, null);
});

test('X enriches authorless status aliases with the proven GraphQL author and merges native references', () => {
  for (const alias of ['https://x.com/i/status/1001', 'https://twitter.com/i/web/status/1001', 'https://x.com/i/status/1001/photo/1']) {
    const value = tweet(); value.permalink = alias;
    const direct = read({ data: { tweetResult: { result: value } } }, alias);
    assert.equal(direct.length, 1);
    assert.equal(direct[0].url, permalink('1001'));
    assert.equal(direct[0].rawUrl, alias);
    assert.equal(direct[0].author, 'example');
    const html = `<a href="${alias}">Status reference</a>${json(timeline([entry(tweet())]))}`;
    const generic = postLinks(parseHTML(html).document, 'https://example.test/');
    assert.equal(generic.length, 1);
    assert.equal(generic[0].url, permalink('1001'));
    assert.equal(generic[0].rawUrl, alias);
    assert.equal(generic[0].author, 'example');
    assert.equal(generic[0].source, 'link');
  }
});

test('X treats an internal timestamp alias and native author link as one DOM post', () => {
  for (const alias of ['/i/status/1001', '/i/status/1001/photo/1']) {
    const html = `<article><a href="${alias}"><time datetime="2024-01-01T00:00:00Z">Date</time></a>`
      + '<a href="/example/status/1001">Native reference</a><p>The same public post.</p></article>';
    const result = postLinks(parseHTML(html).document, profile);
    assert.equal(result.length, 1);
    assert.equal(result[0].url, permalink('1001'));
    assert.equal(result[0].author, 'example');
    assert.equal(result[0].text, 'The same public post.');
    assert.equal(result[0].publishedAt, '2024-01-01T00:00:00.000Z');
  }
});

test('X ignores unsafe and foreign-source media without downloading targets', () => {
  const value = tweet();
  value.legacy.extended_entities = { media: [
    { type: 'photo', media_url_https: 'https://user:secret@media.example.test/private.jpg' },
    { type: 'photo', media_url_https: 'https://media.example.test/quoted.jpg', source_status_id_str: '9999' },
    { type: 'video', video_info: { variants: [
      { content_type: 'video/mp4', bitrate: 1000, url: 'javascript:alert(1)' },
      { content_type: 'video/mp4', bitrate: 128, url: 'https://media.example.test/safe.mp4' },
    ] } },
  ] };
  assert.deepEqual(read(timeline([entry(value)]))[0].media, [{ type: 'video', url: 'https://media.example.test/safe.mp4' }]);
});

test('X real captured public timeline supplies five captions and an observed image without inventing publication dates', async () => {
  const requests = [];
  const result = await api.extractPosts(capturedProfile, {
    mode: 'http', profileRotation: 'off', insecure: false, allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async url => {
      requests.push(url);
      return new Response(captured, { headers: { 'content-type': 'text/html' } });
    },
  });
  assert.equal(result.data.length, 5);
  assert.ok(result.data.every(post => post.author === 'oliverjessner' && typeof post.text === 'string' && post.text.length > 0));
  assert.ok(result.data.every(post => post.publishedAt === null), 'Nov 10 and relative labels do not establish an absolute timestamp');
  assert.deepEqual(result.data.map(post => post.id), ['2120123423468708221', '2129554128279900602',
    '2129261327239528746', '2129257487144562894', '2128874468596400197']);
  assert.equal(result.data[0].text, 'I’m rebuilding Emperor as OpenEmperor. We already have a few buildings, walkers, and some game logic implemented.');
  assert.deepEqual(result.data[0].media, [{ type: 'image', url: 'https://pbs.twimg.com/media/HWww2QIW0AAc_gv?format=jpg&name=large' }]);
  assert.equal(result.data.filter(post => post.media.length).length, 1);
  assert.deepEqual(requests, [capturedProfile]);
});

test('X real card structures preserve pinned discovery order while merging duplicate references and rejecting foreign/quoted cards', () => {
  const { document } = parseHTML(captured);
  const firstCard = document.querySelector('li');
  assert.match(firstCard.textContent, /Pinned/);
  const duplicate = firstCard.cloneNode(true);
  firstCard.parentElement.append(duplicate);
  const foreign = firstCard.cloneNode(true);
  for (const anchor of foreign.querySelectorAll('a[href]')) anchor.setAttribute('href', anchor.getAttribute('href').replace('/oliverjessner', '/foreign'));
  firstCard.parentElement.prepend(foreign);
  const quote = document.createElement('blockquote');
  quote.append(firstCard.cloneNode(true));
  document.querySelector('main').append(quote);
  const result = postLinks(document, capturedProfile);
  assert.equal(result.length, 5);
  assert.equal(result[0].id, '2120123423468708221', 'the observed older pinned card is not promoted to newest by an inferred date');
  assert.ok(result.every(post => post.author === 'oliverjessner'));
  assert.equal(result[0].media.length, 1);
});

test('X native media binding ignores unrelated images and does not turn an observed image URL into a video', () => {
  const { document } = parseHTML(captured);
  const card = document.querySelector('article');
  const unrelated = document.createElement('img');
  unrelated.setAttribute('src', 'https://media.example.test/not-a-post-attachment.jpg');
  card.prepend(unrelated);
  const result = postLinks(document, capturedProfile);
  assert.equal(result[0].media.length, 1);
  assert.equal(result[0].media[0].type, 'image');
  assert.ok(!result[0].media.some(item => item.url.includes('not-a-post-attachment')));
});

test('X captured inert media requires a visible same-post photo link and retains ordinary scopes and hidden rules', () => {
  for (const change of [
    document => document.querySelector('a[href$="/photo/1"]').remove(),
    document => document.querySelector('a[href$="/photo/1"]').setAttribute('href', '/other/status/999/photo/1'),
    document => document.querySelector('img').closest('[inert]').setAttribute('hidden', ''),
    document => document.querySelector('img').closest('[inert]').setAttribute('style', 'display:none'),
    document => document.querySelector('img').closest('[inert]').setAttribute('aria-hidden', 'true'),
    document => document.querySelector('img').closest('[inert]').setAttribute('style', 'visibility:hidden'),
  ]) {
    const { document } = parseHTML(captured);
    change(document);
    assert.deepEqual(postLinks(document, capturedProfile)[0].media, []);
  }
  for (const selector of ['img', '[inert]', 'a[href$="/photo/1"]']) {
    const { document } = parseHTML(captured);
    assert.deepEqual(postLinks(document, capturedProfile, { ignoreSelectors: [selector] })[0].media, [], selector);
  }
});

test('X inert photo binding rejects a frame with an unrelated second image candidate', () => {
  const { document } = parseHTML(captured);
  const image = document.querySelector('img');
  const frame = image.closest('[inert]').parentElement;
  const unrelated = document.createElement('img');
  unrelated.setAttribute('src', 'https://media.example.test/unrelated-sibling.jpg');
  frame.append(unrelated);
  assert.deepEqual(postLinks(document, capturedProfile)[0].media, []);
});
