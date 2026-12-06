'use strict';

const { httpUrl, documentBase } = require('../images');
const { htmlToText } = require('../../utils/html');
const { classifyUrl, platformFor } = require('../../utils/social');
const { isVisible } = require('../../metrics/insights');

const platforms = ['threads', 'x', 'instagram', 'tiktok', 'linkedin', 'youtube'];
const containerSelector = 'article, [role="article"], [data-post-id], [data-testid="tweet"], [data-e2e="user-post-item"], [data-e2e="browse-video"], .feed-shared-update-v2, .occludable-update, [data-urn^="urn:li:activity:"], [data-urn^="urn:li:ugcPost:"]';
const quotedSelector = 'blockquote, [data-quoted-post], [data-reposted-post], [data-recommended-post], [data-testid="quoteTweet"], [data-testid="quotedTweet"], .feed-shared-update-v2__reshared-content, .update-components-reshared-content';
const skippedBranches = new Set(['relatedposts', 'related_posts', 'recommendation', 'recommendations',
  'suggestedposts', 'suggested_posts', 'direct_replies', 'directreplies', 'quoted', 'quoted_post',
  'quotedpost', 'reposted', 'reposted_post', 'repostedpost', 'replies']);
const text = value => typeof value === 'string' ? value.trim() || null : null;

function youtubeAuthor(value, base) {
  const handle = value => typeof value === 'string' && !['.', '..'].includes(value)
    && /^[\p{L}\p{N}\p{M}._·-]+$/u.test(value) ? value.toLowerCase() : null;
  if (typeof value !== 'string' || !value) return null;
  if (/^channel\/UC[A-Za-z0-9_-]{22}$/.test(value)) return value;
  const key = value.match(/^(c|user)\/([^/]+)$/);
  if (key) return handle(key[2]) && `${key[1]}/${handle(key[2])}`;
  if (!value.includes('/') && !value.includes(':')) return handle(value.replace(/^@/, ''));
  const resolved = httpUrl(value, base);
  if (!resolved || platformFor(resolved) !== 'youtube') return null;
  const url = new URL(resolved);
  if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(url.hostname) || url.port) return null;
  let path;
  try { path = decodeURIComponent(url.pathname).replace(/\/+$/, ''); } catch { return null; }
  const match = path.match(/^\/(?:@([^/]+)|(channel|c|user)\/([^/]+))(?:\/(?:videos|shorts|streams))?$/);
  if (!match) return null;
  if (match[1]) return handle(match[1]);
  if (match[2] === 'channel') return /^UC[A-Za-z0-9_-]{22}$/.test(match[3]) ? `channel/${match[3]}` : null;
  return handle(match[3]) && `${match[2]}/${handle(match[3])}`;
}

function profileAuthor(platform, value, base) {
  if (platform === 'youtube') return youtubeAuthor(value, base);
  if (typeof value !== 'string' || !value) return null;
  if (platform === 'linkedin' && /^(?:in|company|school|showcase)\/[\w%-]+$/i.test(value)) return value.toLowerCase();
  if (!value.includes('/') && !value.includes(':')) {
    const handle = value.replace(/^@/, '');
    return platform !== 'linkedin' && (platform === 'x' ? /^\w+$/ : /^[A-Za-z0-9._]+$/).test(handle) ? handle.toLowerCase() : null;
  }
  const resolved = httpUrl(value, base);
  if (!resolved || platformFor(resolved) !== platform) return null;
  const path = new URL(resolved).pathname.replace(/\/+$/, '');
  let match;
  if (platform === 'linkedin') match = path.match(/^\/(in|company|school|showcase)\/([^/]+)(?:\/(?:about|life|people|posts|recent-activity)(?:\/all)?)?$/i);
  else if (platform === 'threads' || platform === 'tiktok') match = path.match(/^\/@([A-Za-z0-9._]+)$/);
  else if (platform === 'instagram') match = path.match(/^\/([A-Za-z0-9._]+)(?:\/(?:reels|tagged))?$/);
  else if (platform === 'x') match = path.match(/^\/(\w+)(?:\/(?:media|with_replies))?$/);
  if (!match) return null;
  if (platform === 'linkedin') return `${match[1]}/${match[2]}`.toLowerCase();
  const classified = classifyUrl(`${new URL(resolved).origin}/${platform === 'threads' || platform === 'tiktok' ? '@' : ''}${match[1]}`);
  return classified.kind === 'profile' ? match[1].toLowerCase() : null;
}

function postIdentity(value, base) {
  const resolved = httpUrl(value, base);
  if (!resolved) return null;
  const target = new URL(resolved);
  const privacyEmbed = ['youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(target.hostname);
  const platform = privacyEmbed ? 'youtube' : platformFor(resolved);
  if (!platforms.includes(platform)) return null;
  let path = target.pathname;
  try { path = decodeURIComponent(path); } catch { return null; }
  let match; let id; let author = null; let url;
  if (platform === 'youtube') {
    if (target.port) return null;
    if (['youtu.be', 'www.youtu.be'].includes(target.hostname)) id = path.match(/^\/([A-Za-z0-9_-]{11})\/?$/)?.[1];
    else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(target.hostname) || privacyEmbed) {
      if (!privacyEmbed && /^\/watch\/?$/.test(path) && target.searchParams.getAll('v').length === 1) id = target.searchParams.get('v');
      else id = path.match(privacyEmbed ? /^\/embed\/([A-Za-z0-9_-]{11})\/?$/ : /^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})\/?$/)?.[1];
    }
    if (/^[A-Za-z0-9_-]{11}$/.test(id || '')) url = `https://www.youtube.com/watch?v=${id}`;
  } else if (platform === 'threads' && (match = path.match(/^\/@([A-Za-z0-9._]+)\/post\/([A-Za-z0-9_-]+)\/?$/))) {
    author = match[1].toLowerCase(); id = match[2]; url = `https://www.threads.com/@${author}/post/${id}`;
  } else if (platform === 'x' && (match = path.match(/^\/i\/(?:web\/)?status\/(\d+)(?:\/(?:photo|video)\/\d+)?\/?$/))) {
    id = match[1]; url = `https://x.com/i/status/${id}`;
  } else if (platform === 'x' && (match = path.match(/^\/(\w+)\/status\/(\d+)(?:\/(?:photo|video)\/\d+)?\/?$/))) {
    author = match[1].toLowerCase(); id = match[2]; url = `https://x.com/${author}/status/${id}`;
  } else if (platform === 'instagram' && (match = path.match(/^\/(?:([A-Za-z0-9._]+)\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/))) {
    author = match[1]?.toLowerCase() || null; id = match[3];
    url = `https://www.instagram.com/${match[2] === 'reels' ? 'reel' : match[2]}/${id}/`;
  } else if (platform === 'tiktok' && (match = path.match(/^\/@([A-Za-z0-9._]+)\/(video|photo)\/(\d+)\/?$/))) {
    author = match[1].toLowerCase(); id = match[3]; url = `https://www.tiktok.com/@${author}/${match[2]}/${id}`;
  } else if (platform === 'linkedin') {
    match = path.match(/^\/feed\/update\/urn:li:(activity|ugcPost):(\d+)\/?$/);
    if (match) id = `${match[1]}:${match[2]}`;
    else {
      match = path.match(/^\/posts\/[^/]*-activity-(\d+)(?:-[^/]*)?\/?$/);
      if (match) id = `activity:${match[1]}`;
    }
    if (id) url = `https://www.linkedin.com/feed/update/urn:li:${id}/`;
  }
  return url ? { platform, id, author, url } : null;
}

function postsCaptureUrl(value) {
  const url = new URL(value);
  if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(url.hostname)
    || !youtubeAuthor(value)) return value;
  const path = url.pathname.replace(/\/+$/, '');
  if (!/^\/(?:@[^/]+|(?:channel|c|user)\/[^/]+)$/.test(path)) return value;
  url.pathname = `${path}/videos`;
  return url.href;
}

function imagePreviewUrl(value, base) {
  const resolved = httpUrl(value, base);
  if (!resolved || postIdentity(resolved, base)) return null;
  let path = new URL(resolved).pathname;
  try { path = decodeURIComponent(path); } catch {}
  return /\.(?:mp4|m4v|webm|mov|avi|mkv|ogv|mpeg|mpg|mpe|ts|mts|m2ts|3gp|3g2|flv|f4v|wmv|m3u8|mpd)$/i.test(path) ? null : resolved;
}

function publishedAt(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0 || !Number.isFinite(new Date(value * 1000).getTime())) return null;
    return new Date(value * 1000).toISOString();
  }
  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/);
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()
    || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function createCollector(document, pageUrl, options = {}) {
  const base = documentBase(document, pageUrl);
  const requestedUrl = options.requestedUrl || pageUrl;
  const direct = postIdentity(requestedUrl, requestedUrl);
  const classified = classifyUrl(requestedUrl);
  const author = platforms.includes(classified.platform) ? profileAuthor(classified.platform, requestedUrl, requestedUrl) : null;
  const target = direct ? { ...direct, kind: 'post' } : { ...classified, ...(author ? { kind: 'profile' } : {}), author };
  const included = (options.includeSelectors || []).map(selector => document.querySelector(selector)).filter(Boolean);
  const ignored = (options.ignoreSelectors || []).flatMap(selector => [...document.querySelectorAll(selector)]);
  const results = []; const records = new Map(); const budgets = new Map();
  const fallbackMediaRecords = new WeakSet();
  const youtubeAliases = new WeakMap();
  const profileUrlAuthor = (platform, value) => {
    const url = httpUrl(value, base);
    return url ? profileAuthor(platform, url, base) : null;
  };

  function inScope(element, script = false) {
    if (!element || element.closest('template, noscript, style, [hidden], [aria-hidden="true"], [inert]')) return false;
    const visibleRoot = script ? element.parentElement : element;
    if (visibleRoot && !isVisible(visibleRoot)) return false;
    return (!options.includeSelectors?.length || included.some(root => root.contains(element)))
      && !ignored.some(root => root.contains(element));
  }
  function visualMediaInScope(element) {
    // X makes decorative media inert while exposing a separate, visible
    // permalink overlay. The DOM reader must prove that binding before using
    // this exception; hidden content and caller scopes still take precedence.
    if (!element || element.closest('script, template, noscript, style, [hidden], [aria-hidden="true"]')) return false;
    for (let node = element; node?.getAttribute; node = node.parentElement) {
      if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!important)?\s*(?:;|$)/i.test(node.getAttribute('style') || '')) return false;
    }
    return (!options.includeSelectors?.length || included.some(root => root.contains(element)))
      && !ignored.some(root => root.contains(element));
  }
  function accepts(identity, knownAuthor, aliases) {
    if (!platforms.includes(target.platform)) return true;
    if (identity.platform !== target.platform) return false;
    if (target.kind === 'profile') return knownAuthor !== null && (knownAuthor === target.author
      || identity.platform === 'youtube' && aliases.has(target.author));
    if (target.kind === 'post' || target.kind === 'video') return identity.id === target.id
      && (!target.author || knownAuthor === target.author);
    return target.platform !== 'youtube';
  }
  function mediaAdd(media, type, rawUrl) {
    const url = httpUrl(rawUrl, base);
    if (url && ['image', 'video'].includes(type) && media.length < 64
      && !media.some(item => item.type === type && item.url === url)) media.push({ type, url });
  }
  function add(rawUrl, source, fields = {}) {
    if (fields.ambiguousAuthor) return;
    const identity = postIdentity(rawUrl, base);
    if (!identity) return;
    const declaredAuthor = fields.author == null ? null : profileAuthor(identity.platform, fields.author, base);
    if (fields.author != null && !declaredAuthor || identity.author && declaredAuthor && identity.author !== declaredAuthor) return;
    const knownAuthor = declaredAuthor || identity.author;
    const aliases = new Set(identity.platform === 'youtube' ? [knownAuthor,
      ...(Array.isArray(fields.authorAliases) ? fields.authorAliases.slice(0, 8).map(value => profileAuthor('youtube', value, base)) : [])].filter(Boolean) : []);
    const channelAliases = [...aliases].filter(alias => alias.startsWith('channel/'));
    if (channelAliases.length > 1) return;
    if (!accepts(identity, knownAuthor, aliases)) return;
    const key = `${identity.platform}/${['x', 'instagram', 'linkedin', 'youtube'].includes(identity.platform) ? '' : `${knownAuthor}/`}${identity.id}`;
    const canonical = identity.platform === 'x' && knownAuthor ? `https://x.com/${knownAuthor}/status/${identity.id}` : identity.url;
    let result = records.get(key);
    if (identity.platform === 'youtube' && result && channelAliases.length) {
      const previousChannels = [...(youtubeAliases.get(result) || [])].filter(alias => alias.startsWith('channel/'));
      if (previousChannels.length && !previousChannels.some(alias => aliases.has(alias))) return;
    }
    if (result?.author && knownAuthor && result.author !== knownAuthor
      && !(identity.platform === 'youtube' && [...aliases].some(alias => youtubeAliases.get(result)?.has(alias)))) return;
    if (!result) {
      result = { url: canonical, rawUrl, platform: identity.platform, id: identity.id, author: knownAuthor,
        text: null, publishedAt: null, media: [], source };
      records.set(key, result); results.push(result);
    }
    if (!result.author && knownAuthor) { result.author = knownAuthor; result.url = canonical; }
    if (identity.platform === 'youtube') {
      const previous = youtubeAliases.get(result) || new Set();
      for (const alias of aliases) previous.add(alias);
      youtubeAliases.set(result, previous);
      if (result.author?.startsWith('channel/') && knownAuthor && !knownAuthor.includes('/')) result.author = knownAuthor;
    }
    result.text ||= text(fields.text);
    result.publishedAt ||= publishedAt(fields.publishedAt);
    const incoming = [];
    for (const item of fields.media || []) mediaAdd(incoming, item.type, item.url);
    if (!incoming.length) return;
    if (fields.mediaFallback === true) {
      // One declared preview represents the post until actual attachments are
      // known. Another alias must not add another preview to the media count.
      if (result.media.length) return;
      for (const item of incoming) mediaAdd(result.media, item.type, item.url);
      fallbackMediaRecords.add(result);
      return;
    }
    if (fallbackMediaRecords.delete(result)) result.media.length = 0;
    for (const item of incoming) mediaAdd(result.media, item.type, item.url);
  }
  function bestVariant(variants) {
    let best = null; let score = -1;
    for (const variant of Array.isArray(variants) ? variants : []) {
      const url = httpUrl(variant?.url, base);
      if (!url) continue;
      const area = typeof variant.width === 'number' && typeof variant.height === 'number'
        && variant.width > 0 && variant.height > 0 ? variant.width * variant.height : 0;
      if (!best || area > score) { best = url; score = area; }
    }
    return best;
  }
  function forPlatform(platform) {
    return { base, target, identity: value => postIdentity(value, base),
      profileAuthor: (name, value) => profileAuthor(name, value, base), profileUrlAuthor, mediaAdd, bestVariant,
      imagePreviewUrl: value => imagePreviewUrl(value, base),
      add(rawUrl, source, fields) {
        if (postIdentity(rawUrl, base)?.platform === platform) add(rawUrl, source, fields);
      },
      walk(root, visit, skip = () => false) {
        if (!budgets.has(platform)) budgets.set(platform, { remaining: 10000 });
        const budget = budgets.get(platform);
        const pending = [[root, 0]];
        while (pending.length && budget.remaining > 0) {
          const [value, depth] = pending.pop();
          if (!value || typeof value !== 'object' || depth > 64) continue;
          budget.remaining--;
          if (visit(value) === false) continue;
          const entries = Object.entries(value);
          for (let index = entries.length - 1; index >= 0; index--) {
            const [key, child] = entries[index];
            if (child && typeof child === 'object' && !skippedBranches.has(key.toLowerCase()) && !skip(key)) pending.push([child, depth + 1]);
          }
        }
      },
    };
  }

  return { base, target, results, inScope, visualMediaInScope, add, mediaAdd, forPlatform,
    identity: value => postIdentity(value, base),
    profileAuthor: (platform, value) => profileAuthor(platform, value, base), profileUrlAuthor };
}

function samePost(left, right) {
  return left.platform === right.platform && left.id === right.id
    && (!left.author || !right.author || left.author === right.author);
}

function primaryDomReference(anchor, identity, ctx) {
  const root = anchor.closest(containerSelector);
  if (!root) return true;
  if (root.matches('[data-is-reply="true"], [data-is-retweet="true"], [data-is-repost="true"]')) return false;
  if (identity.platform === 'linkedin') {
    const urn = root.getAttribute('data-urn');
    const declared = urn && ctx.identity(`https://www.linkedin.com/feed/update/${urn}/`);
    if (declared && declared.id !== identity.id) return false;
  }
  const datedPosts = [];
  for (const post of [...root.querySelectorAll('a[href]')]
    .filter(link => link.closest(containerSelector) === root && !link.closest(quotedSelector) && ctx.inScope(link)
      && [...link.querySelectorAll('time')].some(time => ctx.inScope(time)))
    .map(link => ctx.identity(link.getAttribute('href'))).filter(Boolean)) {
    if (!datedPosts.some(value => samePost(value, post))) datedPosts.push(post);
  }
  return datedPosts.length !== 1 || samePost(datedPosts[0], identity);
}

function domFields(anchor, identity, ctx) {
  const root = anchor.closest(containerSelector);
  if (!root || root.closest(quotedSelector)) return {};
  const owned = element => element.closest(containerSelector) === root && !element.closest(quotedSelector) && ctx.inScope(element);
  const permalinks = [...root.querySelectorAll('a[href]')].filter(owned).map(link => ctx.identity(link.getAttribute('href'))).filter(Boolean);
  if (permalinks.some(post => !samePost(post, identity))) return {};
  const selectors = {
    youtube: '#video-title, [data-post-text], [itemprop="description"]',
    threads: '[data-post-text], [data-testid="post-text"], [itemprop="articleBody"], [itemprop="text"]',
    x: '[data-testid="tweetText"], div[dir="auto"].letterforms-chirp',
    instagram: '[data-testid="post-caption"], [data-post-text], h1',
    tiktok: '[data-e2e="browse-video-desc"], [data-e2e="video-desc"], [data-e2e="user-post-item-desc"]',
    linkedin: '.update-components-text, .feed-shared-update-v2__description, .feed-shared-text__text-view, [data-post-text]',
  };
  const body = [...root.querySelectorAll(selectors[identity.platform])].find(owned);
  const paragraphs = body ? [body] : [...root.querySelectorAll('p')].filter(owned);
  const content = paragraphs.map(element => {
    const clone = element.cloneNode(true);
    const originals = [...element.querySelectorAll('*')]; const copies = [...clone.querySelectorAll('*')];
    for (const [index, child] of originals.entries()) if (!owned(child) || child.matches('button, [role="button"], time')) copies[index].remove();
    return htmlToText(clone.outerHTML);
  }).filter(Boolean).join('\n\n');
  const time = [...root.querySelectorAll('time[datetime], meta[itemprop="datePublished"][content]')].filter(owned)
    .map(element => element.getAttribute('datetime') ?? element.getAttribute('content')).find(value => publishedAt(value));
  let author = identity.author;
  const actorSelector = identity.platform === 'linkedin'
    ? 'a.update-components-actor__meta-link[href], a.feed-shared-actor__container-link[href], .base-main-card__info a.base-main-card__title[href], a[data-tracking-control-name*="actor"][href], a[rel~="author"][href]'
    : 'header a[href], a[rel~="author"][href], [data-testid="post-author"] a[href], [data-testid="User-Name"] a[href], a[data-e2e="browse-username"][href]';
  const authors = new Set([...root.querySelectorAll(actorSelector)].filter(owned)
    .map(link => ctx.profileUrlAuthor(identity.platform, link.getAttribute('href'))).filter(Boolean));
  if (authors.size > 1) return { ambiguousAuthor: true };
  if (authors.size === 1) author = [...authors][0];
  const media = [];
  const nativeXPhoto = element => {
    if (identity.platform !== 'x' || element.localName !== 'img') return false;
    const enclosingLink = element.closest('a[href]');
    if (enclosingLink) {
      const post = ctx.identity(enclosingLink.getAttribute('href'));
      if (!post || !samePost(post, identity)) return false;
    }
    const inert = element.closest('[inert]');
    const frame = inert?.parentElement;
    if (!frame || frame === root || frame.closest(containerSelector) !== root) return false;
    const images = [...frame.querySelectorAll('img[src], img[data-delayed-url]')];
    if (images.length !== 1 || images[0] !== element) return false;
    return [...frame.querySelectorAll('a[href]')].some(link => {
      if (!owned(link)) return false;
      const post = ctx.identity(link.getAttribute('href'));
      if (!post || !samePost(post, identity)) return false;
      try { return /\/status\/\d+\/photo\/\d+\/?$/.test(new URL(link.getAttribute('href'), ctx.base).pathname); } catch { return false; }
    });
  };
  for (const element of root.querySelectorAll('img[src], img[data-delayed-url], video[src], video source[src]')) {
    const nativePhoto = nativeXPhoto(element);
    const inertPhoto = nativePhoto && element.closest(containerSelector) === root && !element.closest(quotedSelector)
      && ctx.visualMediaInScope(element);
    if (!owned(element) && !inertPhoto) continue;
    if (identity.platform === 'tiktok' && identity.url.includes('/video/') && element.localName === 'img') continue;
    const link = element.closest('a[href]');
    if (element.localName === 'img' && link && ctx.profileUrlAuthor(identity.platform, link.getAttribute('href'))) continue;
    if (element.localName === 'img' && !element.closest('figure, [data-post-media], [itemprop="image"], [data-testid="tweetPhoto"], [data-e2e="user-post-item"], .update-components-image, .feed-shared-image')
      && !(identity.platform === 'instagram' && /^Photo by /i.test(element.getAttribute('alt') || ''))
      && !nativePhoto) continue;
    ctx.mediaAdd(media, element.localName === 'img' ? 'image' : 'video', element.getAttribute('data-delayed-url') || element.getAttribute('src'));
  }
  return { author, text: content, publishedAt: time, media };
}

function readJson(script, maxBytes) {
  const type = (script.getAttribute('type') || '').split(';')[0].trim().toLowerCase();
  if (type && !['application/json', 'application/ld+json', 'text/javascript', 'application/javascript', 'module'].includes(type)) return null;
  const content = script.textContent.trim().replace(/^\uFEFF/, '');
  if (!content || Buffer.byteLength(content) > maxBytes) return null;
  try { return { root: JSON.parse(content), type }; } catch {}
  if (type === 'application/json' || type === 'application/ld+json') return null;
  // Accept a known assignment only at the start of a script, after comments.
  // Searching arbitrary JS text could otherwise parse a quoted code example.
  let hydration = content;
  while (hydration.startsWith('//') || hydration.startsWith('/*')) {
    const end = hydration.startsWith('//') ? hydration.indexOf('\n') : hydration.indexOf('*/');
    if (end < 0) return null;
    hydration = hydration.slice(end + (hydration.startsWith('//') ? 1 : 2)).trimStart();
  }
  const assignment = /^(?:(?:var|let|const)\s+)?(?:window(?:\.(?:__INITIAL_STATE__|_sharedData|SIGI_STATE|ytInitialData|ytInitialPlayerResponse)|\[(?:"(?:__INITIAL_STATE__|_sharedData|SIGI_STATE|ytInitialData|ytInitialPlayerResponse)"|'(?:__INITIAL_STATE__|_sharedData|SIGI_STATE|ytInitialData|ytInitialPlayerResponse)')\])|(?:__INITIAL_STATE__|_sharedData|SIGI_STATE|ytInitialData|ytInitialPlayerResponse))\s*=\s*([\[{])/.exec(hydration);
  if (!assignment) return null;
  const start = assignment.index + assignment[0].length - 1;
  let depth = 0; let quoted = false; let escaped = false;
  for (let index = start; index < hydration.length; index++) {
    const char = hydration[index];
    if (quoted) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; }
    else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') depth++;
    else if ((char === '}' || char === ']') && --depth === 0) {
      try { return { root: JSON.parse(hydration.slice(start, index + 1)), type }; } catch { return null; }
    }
  }
  return null;
}

function jsonLd(root, ctx) {
  const platform = ctx.target.platform;
  const selected = platforms.includes(platform) ? [platform] : platforms;
  // One bounded traversal; add() validates the actual platform and target.
  const walker = ctx.forPlatform(selected[0]);
  walker.walk(root, object => {
    const types = [object['@type']].flat().filter(value => typeof value === 'string').map(value => value.split(/[\/#]/).at(-1));
    if (!types.some(type => ['SocialMediaPosting', 'VideoObject'].includes(type))) return;
    const declared = object.url ?? object['@id'];
    const rawUrl = typeof declared === 'string' ? declared : declared?.['@id'];
    const identity = ctx.identity(rawUrl);
    if (!identity) return;
    const actor = [object.author].flat().find(value => value && typeof value === 'object');
    const author = actor?.url ? ctx.profileUrlAuthor(identity.platform, actor.url) : null;
    if (actor?.url && !author) return;
    const media = [];
    for (const [field, type] of [['image', 'image'], ['video', 'video']]) for (const item of [object[field]].flat()) {
      let value = typeof item === 'string' ? item : item?.contentUrl ?? item?.url;
      if (identity.platform === 'youtube') {
        if (media.some(item => item.type === type)) continue;
        value = type === 'image' ? imagePreviewUrl(value, ctx.base) : postIdentity(value, ctx.base) ? null : value;
      }
      ctx.mediaAdd(media, type, value);
    }
    // A video's representative image is a preview, not another attachment
    // beside an explicitly declared media file or a later matching DOM video.
    if (identity.platform === 'youtube' && media.some(item => item.type === 'video')) {
      media.splice(0, media.length, ...media.filter(item => item.type === 'video'));
    }
    const fallback = identity.platform === 'youtube' && !media.some(item => item.type === 'video');
    if (fallback && !media.length) for (const item of [object.thumbnailUrl].flat().slice(0, 64)) {
      ctx.mediaAdd(media, 'image', imagePreviewUrl(typeof item === 'string' ? item : item?.url, ctx.base));
      if (media.length) break;
    }
    ctx.add(rawUrl, 'json-ld', { author, text: object.articleBody ?? object.text ?? object.description ?? (identity.platform === 'youtube' ? object.name : undefined),
      publishedAt: object.datePublished ?? object.uploadDate, media, mediaFallback: fallback });
    return false;
  }, key => ['comment', 'sharedContent', 'citation'].includes(key));
}

module.exports = { createCollector, primaryDomReference, domFields, postIdentity, profileAuthor, publishedAt, readJson, jsonLd, platforms, quotedSelector, postsCaptureUrl };
