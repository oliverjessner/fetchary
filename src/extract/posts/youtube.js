'use strict';

const { publishedAt } = require('./common');

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const videoId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{11}$/.test(value) ? value : null;
const channelId = value => typeof value === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(value) ? value : null;
const label = value => typeof value === 'string' ? value : typeof value?.content === 'string' ? value.content
  : typeof value?.simpleText === 'string' ? value.simpleText
    : Array.isArray(value?.runs) ? value.runs.slice(0, 64).map(run => typeof run?.text === 'string' ? run.text : '').join('') : null;

function read(root, ctx) {
  if (!object(root)) return;
  const authorKey = value => ctx.profileAuthor('youtube', value);
  const urlAuthor = value => ctx.profileUrlAuthor('youtube', value);
  const each = (values, visit) => {
    if (!Array.isArray(values)) return;
    ctx.walk(values, value => {
      if (Array.isArray(value)) return;
      visit(value);
      return false;
    });
  };
  const preview = values => {
    const media = [];
    const candidates = (Array.isArray(values) ? values.slice(0, 64) : [])
      .map(value => ({ url: ctx.imagePreviewUrl(value?.url), width: value?.width, height: value?.height }))
      .filter(value => value.url);
    ctx.mediaAdd(media, 'image', ctx.bestVariant(candidates));
    return media;
  };
  const absolute = values => values.map(publishedAt).find(Boolean);

  function commandId(command, expected) {
    if (!object(command)) return false;
    const id = videoId(command.watchEndpoint?.videoId ?? command.reelWatchEndpoint?.videoId);
    if (!id || id !== expected) return false;
    const declared = command.commandMetadata?.webCommandMetadata?.url;
    if (declared !== undefined) {
      const identity = ctx.identity(declared);
      if (identity?.platform !== 'youtube' || identity.id !== id) return false;
    }
    return true;
  }

  function channelOwner() {
    const metadata = root.metadata?.channelMetadataRenderer;
    const legacy = root.header?.c4TabbedHeaderRenderer;
    const id = channelId(metadata?.externalId ?? legacy?.channelId);
    if (!id || metadata?.externalId && legacy?.channelId && metadata.externalId !== legacy.channelId) return null;
    const channel = authorKey(`channel/${id}`);
    if (!channel) return null;
    const aliases = new Set([channel]);
    const declaredChannel = metadata?.channelUrl;
    if (declaredChannel !== undefined && urlAuthor(declaredChannel) !== channel) return null;
    for (const value of [metadata?.vanityChannelUrl, ...(Array.isArray(metadata?.ownerUrls) ? metadata.ownerUrls.slice(0, 6) : [])]) {
      if (value === undefined) continue;
      const alias = urlAuthor(value);
      if (!alias || alias.startsWith('channel/') && alias !== channel) return null;
      aliases.add(alias);
    }
    const author = [...aliases].find(value => !value.includes('/')) || channel;
    return { id, author, aliases: [...aliases] };
  }

  function cardOwner(card, owner) {
    // Channel upload cards often omit a byline. An explicit byline must agree
    // with the enclosing channel, rather than turning a foreign card into one
    // of that channel's uploads.
    let valid = true;
    const aliases = new Set(owner.aliases);
    const check = endpoint => {
      if (!object(endpoint)) return;
      const browse = endpoint.browseEndpoint;
      const id = channelId(browse?.browseId);
      if (browse?.browseId !== undefined && (!id || id !== owner.id)) { valid = false; return; }
      for (const value of [browse?.canonicalBaseUrl, endpoint.commandMetadata?.webCommandMetadata?.url]) {
        if (value === undefined) continue;
        const alias = urlAuthor(value);
        if (!alias || alias.startsWith('channel/') && alias !== `channel/${owner.id}`
          || !id && !owner.aliases.includes(alias)) valid = false;
        else aliases.add(alias);
      }
    };
    for (const field of ['ownerText', 'shortBylineText', 'longBylineText']) {
      for (const run of Array.isArray(card[field]?.runs) ? card[field].runs.slice(0, 64) : []) check(run?.navigationEndpoint);
    }
    const rows = card.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows;
    for (const row of Array.isArray(rows) ? rows.slice(0, 64) : []) {
      for (const part of Array.isArray(row?.metadataParts) ? row.metadataParts.slice(0, 64) : []) {
        for (const run of Array.isArray(part?.text?.commandRuns) ? part.text.commandRuns.slice(0, 64) : []) check(run?.onTap?.innertubeCommand);
      }
    }
    return valid ? [...aliases].slice(0, 8) : null;
  }

  function card(value, owner) {
    if (!object(value)) return;
    let details; let id; let text; let thumbnails; let command;
    if (object(value.lockupViewModel)) {
      details = value.lockupViewModel;
      if (details.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return;
      id = videoId(details.contentId);
      command = details.rendererContext?.commandContext?.onTap?.innertubeCommand;
      text = label(details.metadata?.lockupMetadataViewModel?.title);
      thumbnails = details.contentImage?.thumbnailViewModel?.image?.sources;
    } else if (object(value.shortsLockupViewModel)) {
      details = value.shortsLockupViewModel;
      command = details.onTap?.innertubeCommand;
      id = videoId(command?.reelWatchEndpoint?.videoId);
      text = label(details.overlayMetadata?.primaryText);
      thumbnails = details.thumbnailViewModel?.thumbnailViewModel?.image?.sources
        ?? details.thumbnailViewModel?.image?.sources;
    } else {
      details = value.videoRenderer ?? value.gridVideoRenderer ?? value.reelItemRenderer;
      if (!object(details)) return;
      id = videoId(details.videoId);
      command = details.navigationEndpoint;
      text = label(details.title ?? details.headline);
      thumbnails = details.thumbnail?.thumbnails;
    }
    if (!id || !commandId(command, id)) return;
    const aliases = cardOwner(details, owner);
    if (!aliases) return;
    const declared = command.commandMetadata?.webCommandMetadata?.url;
    ctx.add(typeof declared === 'string' ? declared : `https://www.youtube.com/watch?v=${id}`, 'embedded-json', {
      author: owner.author, authorAliases: aliases, text,
      // Upload lists expose relative/calendar labels, not absolute timestamps.
      media: preview(thumbnails), mediaFallback: true,
    });
  }

  function uploads() {
    const owner = channelOwner();
    if (!owner) return;
    const tabs = root.contents?.twoColumnBrowseResultsRenderer?.tabs
      ?? root.contents?.singleColumnBrowseResultsRenderer?.tabs;
    for (const value of Array.isArray(tabs) ? tabs.slice(0, 64) : []) {
      const tab = value?.tabRenderer;
      if (tab?.selected !== true) continue;
      const endpoint = tab.endpoint;
      const rawUrl = endpoint?.commandMetadata?.webCommandMetadata?.url;
      if (typeof rawUrl !== 'string') continue;
      let url;
      try { url = new URL(rawUrl, ctx.base); } catch { continue; }
      if (!/\/(?:videos|shorts|streams)\/?$/.test(url.pathname)) continue;
      const profile = new URL(url);
      profile.pathname = profile.pathname.replace(/\/(?:videos|shorts|streams)\/?$/, '');
      if (!owner.aliases.includes(urlAuthor(profile.href))
        || endpoint.browseEndpoint?.browseId !== undefined && endpoint.browseEndpoint.browseId !== owner.id) continue;
      const content = tab.content;
      each(content?.richGridRenderer?.contents, item => card(item.richItemRenderer?.content, owner));
      // Legacy channel grids have an explicit selected uploads tab as well.
      each(content?.sectionListRenderer?.contents, section => {
        each(section.itemSectionRenderer?.contents, item => {
          each(item.gridRenderer?.items, item => card(item, owner));
        });
      });
    }
  }

  function direct() {
    if (ctx.target?.platform !== 'youtube' || !['post', 'video'].includes(ctx.target.kind)) return;
    if (root.playabilityStatus?.status !== undefined && root.playabilityStatus.status !== 'OK') return;
    const details = root.videoDetails;
    const id = videoId(details?.videoId);
    const ownerId = channelId(details?.channelId);
    if (!id || id !== ctx.target.id || !ownerId) return;
    const microformat = root.microformat?.playerMicroformatRenderer;
    if (microformat?.externalVideoId !== undefined && microformat.externalVideoId !== id
      || microformat?.externalChannelId !== undefined && microformat.externalChannelId !== ownerId) return;
    if (microformat?.canonicalUrl !== undefined) {
      const identity = ctx.identity(microformat.canonicalUrl);
      if (identity?.platform !== 'youtube' || identity.id !== id) return;
    }
    const aliases = [`channel/${ownerId}`];
    if (microformat?.ownerProfileUrl !== undefined) {
      const author = urlAuthor(microformat.ownerProfileUrl);
      if (!author || author.startsWith('channel/') && author !== aliases[0]) return;
      if (!aliases.includes(author)) aliases.push(author);
    }
    const author = aliases.find(value => !value.includes('/')) || aliases[0];
    ctx.add(typeof microformat?.canonicalUrl === 'string' ? microformat.canonicalUrl : `https://www.youtube.com/watch?v=${id}`, 'embedded-json', {
      author, authorAliases: aliases,
      text: typeof details.shortDescription === 'string' && details.shortDescription.trim() ? details.shortDescription : details.title,
      publishedAt: absolute([microformat?.publishDate, microformat?.uploadDate, microformat?.liveBroadcastDetails?.startTimestamp]),
      media: preview(details.thumbnail?.thumbnails ?? microformat?.thumbnail?.thumbnails), mediaFallback: true,
    });
  }

  uploads();
  direct();
}

module.exports = { read };
