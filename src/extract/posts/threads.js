'use strict';

const username = value => typeof value === 'string' && /^[A-Za-z0-9._]+$/.test(value) ? value : null;
const shortcode = value => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value) ? value : null;

function read(root, ctx) {
  function post(value) {
    if (!value || !shortcode(value.code) || !username(value.user?.username) || value.text_post_app_info?.is_reply === true) return;
    const url = `https://www.threads.com/@${value.user.username.toLowerCase()}/post/${value.code}`;
    const declared = value.permalink ?? value.url;
    if (declared !== undefined) {
      const identity = ctx.identity(declared);
      if (identity?.platform !== 'threads' || identity.id !== value.code || identity.author !== value.user.username.toLowerCase()) return;
    }
    const media = [];
    const items = Array.isArray(value.carousel_media) && value.carousel_media.length ? value.carousel_media : [value];
    for (const item of items.slice(0, 64)) {
      const video = ctx.bestVariant(item?.video_versions);
      if (video) ctx.mediaAdd(media, 'video', video);
      else ctx.mediaAdd(media, 'image', ctx.bestVariant(item?.image_versions2?.candidates));
    }
    ctx.add(typeof declared === 'string' ? declared : url, 'embedded-json', {
      text: value.caption?.text, publishedAt: value.taken_at, media,
    });
  }
  ctx.walk(root, object => {
    if (!Array.isArray(object.thread_items)) return;
    ctx.walk(object.thread_items, item => {
      if (Array.isArray(item)) return;
      post(item.post);
      return false;
    });
  }, key => key === 'thread_items');
}

module.exports = { read };
