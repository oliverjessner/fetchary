'use strict';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && /^\d+$/.test(value) ? value
  : Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
const handle = value => typeof value === 'string' && /^[A-Za-z0-9._]+$/.test(value) ? value : null;

function read(root, ctx) {
  function authorOf(item, users) {
    if (object(item.author)) return handle(item.author.uniqueId);
    if (object(item.authorInfo)) return handle(item.authorInfo.uniqueId);
    const reference = typeof item.author === 'string' ? item.author : id(item.author);
    if (!reference) return null;
    if (object(users)) {
      const direct = Object.hasOwn(users, reference) && users[reference];
      if (object(direct) && handle(direct.uniqueId)) return direct.uniqueId;
      for (const user of Object.values(users).slice(0, 10000)) {
        if (object(user) && [user.id, user.uid].some(value => id(value) === reference)
          && handle(user.uniqueId)) return user.uniqueId;
      }
    }
    // Older ItemModule records can declare the handle directly. Numeric
    // references need a matching user record; they are not inferred handles.
    return !/^\d+$/.test(reference) ? handle(reference) : null;
  }
  function addresses(value) {
    if (typeof value === 'string') return [value];
    if (!object(value)) return [];
    return [...(Array.isArray(value.urlList) ? value.urlList : []),
      ...(Array.isArray(value.UrlList) ? value.UrlList : [])].slice(0, 64);
  }
  function firstMedia(media, type, values) {
    for (const value of values) {
      const before = media.length;
      ctx.mediaAdd(media, type, value);
      if (media.length > before) return true;
    }
    return false;
  }
  function postMedia(item) {
    const media = [];
    if (Array.isArray(item.imagePost?.images)) {
      for (const image of item.imagePost.images.slice(0, 64)) firstMedia(media, 'image', addresses(image?.imageURL));
      return media;
    }
    const video = item.video;
    if (!object(video)) return media;
    if (firstMedia(media, 'video', [...addresses(video.playAddr), ...addresses(video.downloadAddr),
      ...addresses(video.PlayAddrStruct)])) return media;
    const variants = [];
    for (const variant of Array.isArray(video.bitrateInfo) ? video.bitrateInfo.slice(0, 64) : []) {
      const address = variant?.PlayAddr;
      for (const url of addresses(address)) variants.push({ url, width: address?.Width, height: address?.Height });
    }
    const best = ctx.bestVariant(variants);
    if (best) ctx.mediaAdd(media, 'video', best);
    return media;
  }
  function add(item, users, expectedId) {
    if (!object(item)) return;
    const postId = id(item.id ?? expectedId);
    if (!postId || expectedId && postId !== expectedId) return;
    const username = authorOf(item, users);
    const author = username && ctx.profileAuthor('tiktok', username);
    if (!author) return;
    const kind = Array.isArray(item.imagePost?.images) ? 'photo' : 'video';
    const canonical = `https://www.tiktok.com/@${author}/${kind}/${postId}`;
    const declared = item.shareUrl ?? item.shareInfo?.shareUrl ?? item.webVideoUrl;
    if (declared !== undefined) {
      const target = ctx.identity(declared);
      if (!target || target.platform !== 'tiktok' || target.id !== postId || target.author !== author) return;
    }
    const timestamp = typeof item.createTime === 'string' && /^\d+$/.test(item.createTime)
      ? Number(item.createTime) : item.createTime;
    ctx.add(typeof declared === 'string' ? declared : canonical, 'embedded-json', {
      author, text: item.desc,
      publishedAt: Number.isSafeInteger(timestamp) && timestamp >= 0 ? timestamp : undefined,
      media: postMedia(item),
    });
  }
  function readItems(candidates, users) {
    ctx.walk(candidates, candidate => {
      if (Array.isArray(candidate)) return;
      add(candidate.item, users, candidate.expectedId);
      return false;
    });
  }
  function readModule(state) {
    const items = state.ItemModule;
    const users = state.UserModule?.users;
    const list = state.ItemList?.['user-post']?.list;
    if (object(items) && Array.isArray(list)) {
      const selected = [];
      for (const value of list.slice(0, 10000)) {
        const key = id(value);
        if (key && Object.hasOwn(items, key)) selected.push({ item: items[key], expectedId: key });
      }
      readItems(selected, users);
    }
    // A detail page can identify a single module item even when the profile's
    // user-post list was not embedded. Never enumerate unrelated module items.
    if (ctx.target?.platform === 'tiktok' && ['post', 'video'].includes(ctx.target.kind)
      && object(items) && Object.hasOwn(items, ctx.target.id)) readItems([{ item: items[ctx.target.id], expectedId: ctx.target.id }], users);
  }
  ctx.walk(root, state => {
    if (!object(state)) return;
    if (object(state.ItemModule)) readModule(state);
    const scope = state.__DEFAULT_SCOPE__;
    if (object(scope)) {
      for (const key of ['webapp.video-detail', 'webapp.photo-detail']) {
        const detail = scope[key];
        if (object(detail) && (detail.statusCode === undefined || detail.statusCode === 0)) readItems([{ item: detail.itemInfo?.itemStruct }]);
      }
      const posts = scope['webapp.user-post'];
      if (object(posts) && (posts.statusCode === undefined || posts.statusCode === 0) && Array.isArray(posts.itemList)) {
        readItems(posts.itemList.slice(0, 10000).map(item => ({ item })));
      }
      return false;
    }
    if (object(state.ItemModule)) return false;
  });
}

function readPostResponse(root, ctx) {
  if (!object(root) || !Array.isArray(root.itemList)) return;
  const statuses = [root.status_code, root.statusCode].filter(value => value !== undefined);
  if (!statuses.length || statuses.some(value => value !== 0)) return;
  // Only the capture layer's selected user-post endpoint can supply this
  // shape. Generic scripts still need a named TikTok hydration container.
  read({ __DEFAULT_SCOPE__: { 'webapp.user-post': { statusCode: 0, itemList: root.itemList } } }, ctx);
}

module.exports = { read, readPostResponse };
