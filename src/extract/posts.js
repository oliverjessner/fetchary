'use strict';

const { httpUrl, documentBase } = require('./images');
const { htmlToText } = require('../utils/html');
const { classifyUrl } = require('../utils/social');
const { isVisible } = require('../metrics/insights');

const containerSelector = 'article, [role="article"], [data-post-id]';
const quotedSelector = 'blockquote, [data-quoted-post], [data-reposted-post]';
const skippedBranches = new Set(['relatedposts', 'related_posts', 'recommendation', 'recommendations',
  'suggestedposts', 'suggested_posts', 'direct_replies', 'directreplies', 'quoted', 'quoted_post',
  'quotedpost', 'reposted', 'reposted_post', 'repostedpost', 'replies']);
const username = value => typeof value === 'string' && /^[A-Za-z0-9._]+$/.test(value) ? value : null;
const shortcode = value => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value) ? value : null;
const text = value => typeof value === 'string' ? value.trim() || null : null;

function postIdentity(value, base) {
  const resolved = httpUrl(value, base);
  if (!resolved || classifyUrl(resolved).platform !== 'threads') return null;
  const match = new URL(resolved).pathname.match(/^\/@([A-Za-z0-9._]+)\/post\/([A-Za-z0-9_-]+)\/?$/);
  if (!match) return null;
  const author = match[1].toLowerCase(); const id = match[2];
  return { url: `https://www.threads.com/@${author}/post/${id}`, author, id };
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

function postLinks(document, pageUrl, options = {}) {
  const base = documentBase(document, pageUrl);
  const requestedUrl = options.requestedUrl || pageUrl;
  const page = classifyUrl(requestedUrl);
  const requestedPost = postIdentity(requestedUrl, requestedUrl);
  const included = (options.includeSelectors || []).map(selector => document.querySelector(selector)).filter(Boolean);
  const ignored = (options.ignoreSelectors || []).flatMap(selector => [...document.querySelectorAll(selector)]);
  const results = []; const byIdentity = new Map();
  let remaining = 10000;

  function inScope(element, script = false) {
    if (element.closest('template, noscript, style, [hidden], [aria-hidden="true"], [inert]')) return false;
    const visibleRoot = script ? element.parentElement : element;
    if (visibleRoot && !isVisible(visibleRoot)) return false;
    return (!options.includeSelectors?.length || included.some(root => root.contains(element)))
      && !ignored.some(root => root.contains(element));
  }
  function accepts(identity) {
    if (page.platform !== 'threads') return true;
    if (page.kind === 'profile') return identity.author.toLowerCase() === page.id;
    return page.kind !== 'post' || requestedPost && identity.id === requestedPost.id
      && identity.author.toLowerCase() === requestedPost.author.toLowerCase();
  }
  function mediaAdd(media, type, rawUrl) {
    const url = httpUrl(rawUrl, base);
    if (url && media.length < 64 && !media.some(item => item.type === type && item.url === url)) media.push({ type, url });
  }
  function add(rawUrl, source, fields = {}) {
    const identity = postIdentity(rawUrl, base);
    if (!identity || !accepts(identity)) return;
    const key = `${identity.author.toLowerCase()}/${identity.id}`;
    let result = byIdentity.get(key);
    if (!result) {
      result = { url: identity.url, rawUrl, platform: 'threads', id: identity.id, author: identity.author,
        text: null, publishedAt: null, media: [], source };
      byIdentity.set(key, result); results.push(result);
    }
    result.text ||= text(fields.text);
    result.publishedAt ||= publishedAt(fields.publishedAt);
    for (const item of fields.media || []) mediaAdd(result.media, item.type, item.url);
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
  function embeddedMedia(post) {
    const media = [];
    const items = Array.isArray(post.carousel_media) && post.carousel_media.length ? post.carousel_media : [post];
    for (const item of items.slice(0, 64)) {
      const video = bestVariant(item?.video_versions);
      if (video) mediaAdd(media, 'video', video);
      else mediaAdd(media, 'image', bestVariant(item?.image_versions2?.candidates));
    }
    return media;
  }
  function embeddedPost(post) {
    if (!post || typeof post !== 'object' || !shortcode(post.code) || !username(post.user?.username)) return;
    if (post.text_post_app_info?.is_reply === true) return;
    const url = `https://www.threads.com/@${post.user.username.toLowerCase()}/post/${post.code}`;
    const declared = post.permalink ?? post.url;
    if (declared !== undefined) {
      const identity = postIdentity(declared, base);
      if (!identity || identity.id !== post.code || identity.author.toLowerCase() !== post.user.username.toLowerCase()) return;
    }
    add(typeof declared === 'string' ? declared : url, 'embedded-json', {
      text: post.caption?.text, publishedAt: post.taken_at, media: embeddedMedia(post),
    });
  }
  function walk(root, visit, skip) {
    const pending = [[root, 0]];
    while (pending.length && remaining > 0) {
      const [value, depth] = pending.pop();
      if (!value || typeof value !== 'object' || depth > 64) continue;
      remaining--;
      visit(value);
      const entries = Object.entries(value);
      for (let index = entries.length - 1; index >= 0; index--) {
        const [key, child] = entries[index];
        if (child && typeof child === 'object' && !skip(key)) pending.push([child, depth + 1]);
      }
    }
  }
  function jsonLdPost(object) {
    const types = [object['@type']].flat().filter(value => typeof value === 'string').map(value => value.split(/[\/#]/).at(-1));
    if (!types.includes('SocialMediaPosting')) return;
    const declared = object.url ?? object['@id'];
    const rawUrl = typeof declared === 'string' ? declared : declared?.['@id'];
    const identity = postIdentity(rawUrl, base);
    if (!identity) return;
    const author = [object.author].flat().find(value => value && typeof value === 'object');
    if (author?.url) {
      const authorUrl = httpUrl(author.url, base);
      const authorIdentity = authorUrl && classifyUrl(authorUrl);
      if (authorIdentity?.platform !== 'threads' || authorIdentity.kind !== 'profile'
        || authorIdentity.id !== identity.author.toLowerCase()) return;
    }
    const media = [];
    for (const [field, type] of [['image', 'image'], ['video', 'video']]) {
      for (const item of [object[field]].flat()) mediaAdd(media, type,
        typeof item === 'string' ? item : item?.contentUrl ?? item?.url);
    }
    add(rawUrl, 'json-ld', { text: object.articleBody ?? object.text, publishedAt: object.datePublished, media });
  }
  function readScript(script) {
    const type = (script.getAttribute('type') || '').split(';')[0].trim().toLowerCase();
    if (!['application/json', 'application/ld+json'].includes(type)) return;
    const content = script.textContent.trim().replace(/^\uFEFF/, '');
    if (Buffer.byteLength(content) > (options.maxResponseBytes ?? 45 * 1024 * 1024)) return;
    let root;
    try { root = JSON.parse(content); } catch { return; }
    if (type === 'application/ld+json') {
      walk(root, jsonLdPost, key => skippedBranches.has(key.toLowerCase()) || ['comment', 'sharedContent', 'citation'].includes(key));
      return;
    }
    if (!/"thread_items"\s*:/.test(content)) return;
    walk(root, object => {
      if (Array.isArray(object.thread_items)) for (const item of object.thread_items) {
        if (--remaining < 0) break;
        embeddedPost(item?.post);
      }
    }, key => key === 'thread_items' || skippedBranches.has(key.toLowerCase()));
  }
  function domPost(anchor, identity) {
    const root = anchor.closest(containerSelector);
    if (!root || root.closest(quotedSelector)) return {};
    const owned = element => element.closest(containerSelector) === root && !element.closest(quotedSelector) && inScope(element);
    const permalinks = [...root.querySelectorAll('a[href]')].filter(owned)
      .map(link => postIdentity(link.getAttribute('href'), base)).filter(Boolean);
    if (permalinks.some(post => post.url !== identity.url)) return {};
    const body = [...root.querySelectorAll('[data-post-text], [data-testid="post-text"], [itemprop="articleBody"], [itemprop="text"]')].find(owned);
    const paragraphs = body ? [body] : [...root.querySelectorAll('p')].filter(owned);
    const content = paragraphs.map(element => {
      const clone = element.cloneNode(true);
      const originalChildren = [...element.querySelectorAll('*')];
      const clonedChildren = [...clone.querySelectorAll('*')];
      for (const [index, child] of originalChildren.entries()) {
        if (!owned(child) || child.matches('button, [role="button"], time')) clonedChildren[index].remove();
      }
      return htmlToText(clone.outerHTML);
    }).filter(Boolean).join('\n\n');
    const time = [...root.querySelectorAll('time[datetime], meta[itemprop="datePublished"][content]')].filter(owned)
      .map(element => element.getAttribute('datetime') ?? element.getAttribute('content')).find(value => publishedAt(value));
    const media = [];
    for (const element of root.querySelectorAll('img[src], video[src], video source[src]')) {
      if (!owned(element)) continue;
      const link = element.closest('a[href]');
      if (element.localName === 'img' && link && classifyUrl(httpUrl(link.getAttribute('href'), base) || '').kind === 'profile') continue;
      if (element.localName === 'img' && !element.closest('figure, [data-post-media], [itemprop="image"]')) continue;
      mediaAdd(media, element.localName === 'img' ? 'image' : 'video', element.getAttribute('src'));
    }
    return { text: content, publishedAt: time, media };
  }

  for (const element of document.querySelectorAll('a[href], script[type]')) {
    if (element.closest(quotedSelector)) continue;
    const script = element.localName === 'script';
    if (!inScope(element, script)) continue;
    if (script) { readScript(element); continue; }
    const rawUrl = element.getAttribute('href');
    const identity = postIdentity(rawUrl, base);
    if (identity && accepts(identity)) add(rawUrl, 'link', domPost(element, identity));
  }
  return results;
}

module.exports = { postLinks };
