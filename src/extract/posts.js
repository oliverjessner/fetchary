'use strict';

const { createCollector, primaryDomReference, domFields, readJson, jsonLd, quotedSelector } = require('./posts/common');
const adapters = [
  ['youtube', require('./posts/youtube'), /"(?:videoDetails|twoColumnBrowseResultsRenderer|singleColumnBrowseResultsRenderer|playerMicroformatRenderer)"\s*:/],
  ['threads', require('./posts/threads'), /"thread_items"\s*:/],
  ['x', require('./posts/x'), /"(?:tweet_results|tweetResult|tweets|instructions)"\s*:/],
  ['instagram', require('./posts/instagram'), /"(?:edge_owner_to_timeline_media|shortcode_media|xdt_shortcode_media|xdt_api__v1__feed__user_timeline_graphql_connection|polaris_ordered_timeline_connection|xig_polaris_media)"\s*:/],
  ['tiktok', require('./posts/tiktok'), /"(?:__DEFAULT_SCOPE__|ItemModule|ItemList)"\s*:/],
  ['linkedin', require('./posts/linkedin'), /(?:UpdateV2|"(?:updateMetadata|activityUrn|activity|ugcPost|elements|included)"\s*:)/],
];

function postLinks(document, pageUrl, options = {}) {
  const ctx = createCollector(document, pageUrl, options);
  for (const element of document.querySelectorAll('a[href], script')) {
    if (element.closest(quotedSelector)) continue;
    const script = element.localName === 'script';
    if (!ctx.inScope(element, script)) continue;
    if (!script) {
      const rawUrl = element.getAttribute('href');
      const identity = ctx.identity(rawUrl);
      if (identity && primaryDomReference(element, identity, ctx)) ctx.add(rawUrl, 'link', domFields(element, identity, ctx));
      continue;
    }
    const parsed = readJson(element, options.maxResponseBytes ?? 45 * 1024 * 1024);
    if (!parsed) continue;
    if (parsed.type === 'application/ld+json') { jsonLd(parsed.root, ctx); continue; }
    for (const [platform, adapter, hint] of adapters) {
      if (ctx.target.platform && adapters.some(([name]) => name === ctx.target.platform) && platform !== ctx.target.platform) continue;
      if (hint.test(element.textContent)) adapter.read(parsed.root, ctx.forPlatform(platform));
    }
  }
  // Network records cannot prove a DOM selector scope. Only use the captured
  // profile's own response data while the final page still identifies it.
  if (Array.isArray(options.postResponses) && !options.includeSelectors?.length && !options.ignoreSelectors?.length
    && ctx.target.platform === 'tiktok' && ctx.target.kind === 'profile' && ctx.target.author
    && ctx.profileUrlAuthor('tiktok', pageUrl) === ctx.target.author) {
    const adapter = require('./posts/tiktok');
    for (const response of options.postResponses.slice(0, 16)) adapter.readPostResponse(response, ctx.forPlatform('tiktok'));
  }
  if (Array.isArray(options.postResponses) && !options.includeSelectors?.length && !options.ignoreSelectors?.length
    && ctx.target.platform === 'linkedin' && ctx.target.kind === 'profile' && ctx.target.author
    && ctx.profileUrlAuthor('linkedin', pageUrl) === ctx.target.author) {
    const adapter = require('./posts/linkedin');
    for (const response of options.postResponses.slice(0, 16)) adapter.read(response, ctx.forPlatform('linkedin'));
  }
  return ctx.results;
}

module.exports = { postLinks };
