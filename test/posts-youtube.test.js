'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const api = require('../src');
const { postLinks } = require('../src/extract/posts');

const profile = 'https://www.youtube.com/@example/videos';
const channelId = 'UCAbCdEfGhIjKlMnOpQrStUv';
const foreignChannel = 'UCZyXwVuTsRqPoNmLkJiHgFe';
const id = 'AbCdEfGhI_1';
const otherId = 'AbCdEfGhI_2';
const watch = value => `https://www.youtube.com/watch?v=${value}`;
const script = (value, assignment = 'ytInitialData') => `<script>var ${assignment} = ${JSON.stringify(value)};</script>`;
const read = (value, url = profile, assignment = 'ytInitialData') => postLinks(parseHTML(script(value, assignment)).document, url);
const fixture = tag => fs.readFileSync(path.join(__dirname, `fixtures/social/youtube-${tag}-real-2026-12-06.html`), 'utf8');

// Authored regression data follows the observed channel/player structures;
// all live evidence is kept separately in the reduced real-capture fixtures.
function command(value = id, kind = 'watch') {
  return { commandMetadata: { webCommandMetadata: { url: kind === 'watch' ? `/watch?v=${value}` : `/shorts/${value}` } },
    [kind === 'watch' ? 'watchEndpoint' : 'reelWatchEndpoint']: { videoId: value } };
}
function modern(value = id) {
  return { richItemRenderer: { content: { lockupViewModel: {
    contentId: value, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: { title: { content: 'An authored upload.' } } },
    rendererContext: { commandContext: { onTap: { innertubeCommand: command(value) } } },
    contentImage: { thumbnailViewModel: { image: { sources: [{ url: 'https://images.example.test/preview.jpg', width: 640, height: 360 }] } } },
  } } } };
}
function channel(items = [modern()]) {
  return { metadata: { channelMetadataRenderer: { externalId: channelId,
    channelUrl: `https://www.youtube.com/channel/${channelId}`, ownerUrls: ['https://www.youtube.com/@Example'] } },
  contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: {
    selected: true, endpoint: { commandMetadata: { webCommandMetadata: { url: '/@example/videos' } }, browseEndpoint: { browseId: channelId } },
    content: { richGridRenderer: { contents: items } },
  } }] } } };
}
const tab = value => value.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer;
function player() {
  return { videoDetails: { videoId: id, channelId, title: 'An authored video title.', shortDescription: 'The actual video description.',
    thumbnail: { thumbnails: [{ url: 'https://images.example.test/small.jpg', width: 160, height: 90 },
      { url: 'https://images.example.test/large.jpg', width: 1280, height: 720 }] } },
  microformat: { playerMicroformatRenderer: { externalVideoId: id, externalChannelId: channelId,
    canonicalUrl: watch(id), ownerProfileUrl: 'https://www.youtube.com/@Example', publishDate: '2026-12-01T12:00:00+01:00' } },
  streamingData: { formats: [{ url: 'https://video.example.test/not-extracted.mp4' }] } };
}

test('YouTube real channel lockups expose upload titles and observed previews through one library capture', async () => {
  const requests = [];
  const result = await api.extractPosts('https://www.youtube.com/@oliverjessner/videos', {
    mode: 'auto', profileRotation: 'off', allowPrivateNetwork: true, cacheTtlMs: 0,
    fetch: async url => { requests.push(url); return new Response(fixture('channel'), { headers: { 'content-type': 'text/html' } }); },
    launchBrowser: async () => assert.fail('known HTTP upload data does not require rendering'),
  });
  assert.equal(result.captureMode, 'http');
  assert.deepEqual(result.data.map(post => post.id), ['4mwxAcGQjnI', '7L4gAUMNXcs', 'ltPbU0pxsZg']);
  assert.ok(result.data.every(post => post.author === 'oliverjessner' && post.source === 'embedded-json'));
  assert.ok(result.data.every(post => post.publishedAt === null && post.media.length === 1 && post.media[0].type === 'image'));
  assert.equal(result.data[0].text, 'The Nintendo DSi is back?! This handheld is insane');
  assert.deepEqual(result.data[0].media, [{ type: 'image', url: 'https://i.ytimg.com/vi/4mwxAcGQjnI/hq720.jpg' }]);
  assert.deepEqual(requests, ['https://www.youtube.com/@oliverjessner/videos']);
});

test('YouTube real modern Shorts lockups retain their native IDs, titles and image previews', () => {
  const posts = postLinks(parseHTML(fixture('shorts')).document, 'https://www.youtube.com/@oliverjessner/shorts');
  assert.deepEqual(posts.map(post => post.id), ['pkQfGUIA-98', 'Is4JOmOobCA', '0yDmzvsJbjQ']);
  assert.equal(posts[0].url, watch('pkQfGUIA-98'));
  assert.equal(posts[0].rawUrl, '/shorts/pkQfGUIA-98');
  assert.equal(posts[0].text, 'Xbox on Android: What on earth happened to X1 Box?!');
  assert.ok(posts.every(post => post.publishedAt === null && post.author === 'oliverjessner'));
  assert.deepEqual(posts[0].media, [{ type: 'image', url: 'https://i.ytimg.com/vi/pkQfGUIA-98/sardefault.jpg' }]);
});

test('YouTube real matching player metadata supplies an absolute date and proven owner without extracting streams', () => {
  const posts = postLinks(parseHTML(fixture('video')).document, watch('4mwxAcGQjnI'));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].author, 'oliverjessner');
  assert.equal(posts[0].publishedAt, '2026-09-30T16:46:18.000Z');
  assert.match(posts[0].text, /^Der Anbernic RG DS Plus im ersten Schnelltest:/);
  assert.deepEqual(posts[0].media, [{ type: 'image', url: 'https://i.ytimg.com/vi/4mwxAcGQjnI/maxresdefault.jpg' }]);
});

test('YouTube channel and handle aliases require explicit same-channel metadata', () => {
  const value = channel();
  for (const url of [profile, 'https://www.youtube.com/@EXAMPLE', `https://www.youtube.com/channel/${channelId}`]) {
    assert.equal(read(value, url)[0].author, 'example');
  }
  assert.deepEqual(read(value, 'https://www.youtube.com/@other/videos'), []);
  assert.deepEqual(read(value, `https://www.youtube.com/channel/${channelId.toLowerCase()}`), []);
  value.metadata.channelMetadataRenderer.channelUrl = `https://www.youtube.com/channel/${foreignChannel}`;
  assert.deepEqual(read(value), []);
});

test('YouTube legacy selected upload grids use a stable channel ID when no handle is exposed', () => {
  const value = channel();
  delete value.metadata.channelMetadataRenderer.ownerUrls;
  tab(value).endpoint.commandMetadata.webCommandMetadata.url = `/channel/${channelId}/videos`;
  tab(value).content = { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: [{ gridRenderer: { items: [
    { gridVideoRenderer: { videoId: id, navigationEndpoint: command(), title: { runs: [{ text: 'A legacy upload.' }] },
      thumbnail: { thumbnails: [{ url: 'https://images.example.test/legacy.jpg' }] },
      shortBylineText: { runs: [{ text: 'A display name is not a handle', navigationEndpoint: { browseEndpoint: { browseId: channelId } } }] } } },
  ] } }] } }] } };
  const posts = read(value, `https://www.youtube.com/channel/${channelId}/videos`);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].author, `channel/${channelId}`);
  assert.equal(posts[0].text, 'A legacy upload.');
});

test('YouTube rejects home, playlist, unselected, foreign and arbitrary recommendation sources', () => {
  for (const pathname of ['/@example/featured', '/@example/playlists', '/@other/videos']) {
    const value = channel(); tab(value).endpoint.commandMetadata.webCommandMetadata.url = pathname;
    assert.deepEqual(read(value), [], pathname);
  }
  const unselected = channel(); tab(unselected).selected = false;
  assert.deepEqual(read(unselected), []);
  const wrongEndpoint = channel(); tab(wrongEndpoint).endpoint.browseEndpoint.browseId = foreignChannel;
  assert.deepEqual(read(wrongEndpoint), []);
  const recommendations = channel([]);
  recommendations.recommendations = channel([modern(otherId)]);
  recommendations.contents.twoColumnWatchNextResults = { secondaryResults: { results: [modern(otherId)] } };
  tab(recommendations).content.richGridRenderer.contents.push({ richSectionRenderer: { content: { richShelfRenderer: { contents: [modern(otherId)] } } } });
  assert.deepEqual(read(recommendations), []);
  assert.deepEqual(read({ unrelated: channel() }), []);
  assert.deepEqual(read({ videoRenderer: { videoId: id, navigationEndpoint: command() } }), []);
});

test('YouTube verifies card IDs, video content types, native command URLs and explicit foreign bylines', () => {
  const rows = [];
  let item = modern(); item.richItemRenderer.content.lockupViewModel.rendererContext.commandContext.onTap.innertubeCommand = command(otherId); rows.push(item);
  item = modern(); item.richItemRenderer.content.lockupViewModel.contentType = 'LOCKUP_CONTENT_TYPE_PLAYLIST'; rows.push(item);
  for (const url of ['javascript:alert(1)', 'https://elsewhere.example.test/watch?v=' + id, '/watch?v=' + otherId]) {
    item = modern(); item.richItemRenderer.content.lockupViewModel.rendererContext.commandContext.onTap.innertubeCommand.commandMetadata.webCommandMetadata.url = url; rows.push(item);
  }
  item = modern(); item.richItemRenderer.content.lockupViewModel.shortBylineText = { runs: [{ navigationEndpoint: { browseEndpoint: { browseId: foreignChannel } } }] }; rows.push(item);
  rows.push(modern('not-valid'));
  assert.deepEqual(read(channel(rows)), []);
});

test('YouTube explicit modern byline commands reject another channel while preserving matching declared aliases', () => {
  const value = channel();
  const card = tab(value).content.richGridRenderer.contents[0].richItemRenderer.content.lockupViewModel;
  card.metadata.lockupMetadataViewModel.metadata = { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: {
    content: 'Uploader', commandRuns: [{ onTap: { innertubeCommand: { browseEndpoint: { browseId: foreignChannel, canonicalBaseUrl: '/@other' } } } }],
  } }] }] } };
  assert.deepEqual(read(value), []);
  card.metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows[0].metadataParts[0].text.commandRuns[0].onTap.innertubeCommand.browseEndpoint = { browseId: channelId, canonicalBaseUrl: '/@example' };
  assert.equal(read(value).length, 1);
});

test('YouTube URL-only modern and legacy bylines must match an already-proven channel alias', () => {
  for (const modernCard of [true, false]) {
    for (const [url, accepted] of [['/@example', true], [`/channel/${channelId}`, true], ['/@other', false],
      [`/channel/${foreignChannel}`, false], ['javascript:alert(1)', false]]) {
      const endpoint = { commandMetadata: { webCommandMetadata: { url } } };
      const item = modernCard ? modern() : { richItemRenderer: { content: { videoRenderer: {
        videoId: id, title: { simpleText: 'A legacy upload.' }, navigationEndpoint: command(),
      } } } };
      const details = item.richItemRenderer.content.lockupViewModel ?? item.richItemRenderer.content.videoRenderer;
      if (modernCard) details.metadata.lockupMetadataViewModel.metadata = { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: {
        commandRuns: [{ onTap: { innertubeCommand: endpoint } }],
      } }] }] } };
      else details.shortBylineText = { runs: [{ navigationEndpoint: endpoint }] };
      assert.equal(read(channel([item])).length, accepted ? 1 : 0, `${modernCard ? 'modern' : 'legacy'} ${url}`);
    }
  }
});

test('YouTube canonical output preserves the actual declared upload and player raw references', () => {
  const listing = channel();
  tab(listing).content.richGridRenderer.contents[0].richItemRenderer.content.lockupViewModel.rendererContext.commandContext.onTap.innertubeCommand.commandMetadata.webCommandMetadata.url = `/watch?v=${id}&feature=upload`;
  const listed = read(listing)[0];
  assert.equal(listed.url, watch(id));
  assert.equal(listed.rawUrl, `/watch?v=${id}&feature=upload`);
  const value = player(); value.microformat.playerMicroformatRenderer.canonicalUrl = `${watch(id)}&feature=share`;
  const direct = read(value, watch(id), 'ytInitialPlayerResponse')[0];
  assert.equal(direct.url, watch(id));
  assert.equal(direct.rawUrl, `${watch(id)}&feature=share`);
});

test('YouTube direct player results require the exact requested video and consistent owner/microformat IDs', () => {
  assert.deepEqual(read(player(), profile, 'ytInitialPlayerResponse'), []);
  assert.deepEqual(read(player(), watch(otherId), 'ytInitialPlayerResponse'), []);
  assert.deepEqual(read({ recommendations: player() }, watch(id), 'ytInitialPlayerResponse'), []);
  for (const mutate of [
    value => { value.playabilityStatus = { status: 'LOGIN_REQUIRED' }; },
    value => { value.playabilityStatus = { status: 'ERROR' }; },
    value => { value.videoDetails.channelId = 'Display name'; },
    value => { value.microformat.playerMicroformatRenderer.externalVideoId = otherId; },
    value => { value.microformat.playerMicroformatRenderer.externalChannelId = foreignChannel; },
    value => { value.microformat.playerMicroformatRenderer.ownerProfileUrl = `https://www.youtube.com/channel/${foreignChannel}`; },
    value => { value.microformat.playerMicroformatRenderer.canonicalUrl = watch(otherId); },
  ]) {
    const value = player(); mutate(value);
    assert.deepEqual(read(value, watch(id), 'ytInitialPlayerResponse'), []);
  }
});

test('YouTube direct text, dates and previews use declared source fields without guessing missing data', () => {
  const value = player();
  const posts = read(value, watch(id), 'ytInitialPlayerResponse');
  assert.equal(posts[0].text, 'The actual video description.');
  assert.equal(posts[0].publishedAt, '2026-12-01T11:00:00.000Z');
  assert.deepEqual(posts[0].media, [{ type: 'image', url: 'https://images.example.test/large.jpg' }]);
  delete value.microformat;
  value.videoDetails.shortDescription = '  ';
  value.videoDetails.author = 'A display name must not become a handle';
  const missing = read(value, watch(id), 'ytInitialPlayerResponse')[0];
  assert.equal(missing.author, `channel/${channelId}`);
  assert.equal(missing.text, 'An authored video title.');
  assert.equal(missing.publishedAt, null);
  delete value.videoDetails.thumbnail;
  assert.deepEqual(read(value, watch(id), 'ytInitialPlayerResponse')[0].media, []);
});

test('YouTube never converts relative or calendar-only publication labels into absolute dates', () => {
  for (const date of ['2 months ago', '2026-12-01', 'Dec 1, 2026', '2026-12-01T12:00:00', '2026-02-31T12:00:00Z']) {
    const value = player(); value.microformat.playerMicroformatRenderer.publishDate = date;
    assert.equal(read(value, watch(id), 'ytInitialPlayerResponse')[0].publishedAt, null, date);
  }
  const value = player();
  value.microformat.playerMicroformatRenderer.publishDate = 'yesterday';
  value.microformat.playerMicroformatRenderer.uploadDate = '2026-12-01T12:00:00Z';
  assert.equal(read(value, watch(id), 'ytInitialPlayerResponse')[0].publishedAt, '2026-12-01T12:00:00.000Z');
  value.microformat.playerMicroformatRenderer.publishDate = '2026-02-31T12:00:00Z';
  assert.equal(read(value, watch(id), 'ytInitialPlayerResponse')[0].publishedAt, '2026-12-01T12:00:00.000Z');
});

test('YouTube unsafe thumbnails are skipped and watch pages are never typed as video media', () => {
  const value = player();
  value.videoDetails.thumbnail.thumbnails = [
    { url: 'javascript:alert(1)', width: 8000, height: 8000 },
    { url: 'https://user:secret@images.example.test/private.jpg', width: 8000, height: 8000 },
    { url: 'https://images.example.test/safe.jpg', width: 320, height: 180 },
  ];
  assert.deepEqual(read(value, watch(id), 'ytInitialPlayerResponse')[0].media, [{ type: 'image', url: 'https://images.example.test/safe.jpg' }]);
});

test('YouTube preview selection rejects post pages and video files before choosing the next declared image', () => {
  const invalid = [watch(id), `https://youtu.be/${id}`, `https://www.youtube.com/shorts/${id}`,
    'https://images.example.test/actual.mp4', 'https://images.example.test/actual.WEBM?width=1280',
    'https://images.example.test/actual.%6d3u8?width=1280', 'https://images.example.test/actual.mpd',
    'javascript:alert(1)', 'https://user:secret@images.example.test/private.jpg'];
  const safe = { url: 'https://images.example.test/actual-preview.jpg?width=320', width: 320, height: 180 };
  for (const withFallback of [false, true]) {
    const thumbnails = invalid.map(url => ({ url, width: 8000, height: 8000 }));
    if (withFallback) thumbnails.push(safe);
    const value = player(); value.videoDetails.thumbnail.thumbnails = thumbnails;
    const listing = channel();
    tab(listing).content.richGridRenderer.contents[0].richItemRenderer.content.lockupViewModel.contentImage.thumbnailViewModel.image.sources = thumbnails;
    const expected = withFallback ? [{ type: 'image', url: safe.url }] : [];
    assert.deepEqual(read(value, watch(id), 'ytInitialPlayerResponse')[0].media, expected);
    assert.deepEqual(read(listing)[0].media, expected);
  }
});

test('YouTube duplicate upload cards and bare permalink aliases enrich one post with one preview', () => {
  const value = channel([modern(), modern()]);
  tab(value).endpoint.commandMetadata.webCommandMetadata.url = profile;
  for (const item of tab(value).content.richGridRenderer.contents) {
    item.richItemRenderer.content.lockupViewModel.rendererContext.commandContext.onTap.innertubeCommand.commandMetadata.webCommandMetadata.url = watch(id);
  }
  const document = parseHTML(`<a href="https://youtu.be/${id}">Same public video</a>${script(value)}`).document;
  const posts = postLinks(document, 'https://example.test/');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, watch(id));
  assert.equal(posts[0].author, 'example');
  assert.equal(posts[0].text, 'An authored upload.');
  assert.equal(posts[0].media.length, 1);
});

test('YouTube embedded sources respect caller DOM scope and do not parse quoted JavaScript examples', () => {
  const html = `<main>${script(channel())}</main><aside>${script(channel([modern(otherId)]))}</aside>`;
  const scoped = postLinks(parseHTML(html).document, profile, { includeSelectors: ['main'] });
  assert.deepEqual(scoped.map(post => post.id), [id]);
  assert.deepEqual(postLinks(parseHTML(html).document, profile, { ignoreSelectors: ['script'] }), []);
  for (const wrapped of [`<div hidden>${script(channel())}</div>`, `<script>console.log(${JSON.stringify(script(channel()))});</script>`]) {
    assert.deepEqual(postLinks(parseHTML(wrapped).document, profile), []);
  }
});
