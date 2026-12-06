'use strict';

const updateType = 'com.linkedin.voyager.feed.render.UpdateV2';
const wrapperType = 'com.linkedin.voyager.feed.Update';
const urnIdentity = value => typeof value === 'string' ? value.match(/^urn:li:(activity|ugcPost):([1-9]\d*)$/) : null;

function timestamp(value) {
  if (typeof value === 'string') return value;
  if (!Number.isSafeInteger(value) || value < 0) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function read(root, ctx) {
  const included = new Map();
  for (const list of [root?.included, root?.data?.included]) {
    if (!Array.isArray(list)) continue;
    for (const object of list.slice(0, 10000)) if (typeof object?.entityUrn === 'string') included.set(object.entityUrn, object);
  }
  const resolve = value => typeof value === 'string' ? included.get(value) : value;
  const field = (object, name) => resolve(object?.[name] ?? object?.[`*${name}`]);

  function image(media, view) {
    view = resolve(view);
    if (!view || typeof view !== 'object') return;
    for (const attribute of Array.isArray(view.attributes) ? view.attributes : []) {
      const vector = resolve(attribute?.vectorImage);
      if (!vector || typeof vector.rootUrl !== 'string') continue;
      const variants = (Array.isArray(vector.artifacts) ? vector.artifacts : []).map(artifact => ({
        url: typeof artifact?.fileIdentifyingUrlPathSegment === 'string' ? vector.rootUrl + artifact.fileIdentifyingUrlPathSegment : null,
        width: artifact?.width, height: artifact?.height,
      }));
      ctx.mediaAdd(media, 'image', ctx.bestVariant(variants));
    }
    ctx.mediaAdd(media, 'image', view.url ?? view.contentUrl);
  }

  function mediaOf(content) {
    const media = [];
    content = resolve(content);
    if (!content || typeof content !== 'object') return media;
    for (const view of [content.image, content.largeImage, ...(Array.isArray(content.images) ? content.images.slice(0, 64) : [])]) image(media, view);
    const video = field(content, 'videoPlayMetadata');
    for (const stream of (Array.isArray(video?.playableStreams) ? video.playableStreams : []).slice(0, 64)) {
      for (const location of (Array.isArray(stream?.streamingLocations) ? stream.streamingLocations : []).slice(0, 64)) ctx.mediaAdd(media, 'video', location?.url);
    }
    return media;
  }

  function update(value) {
    let object = resolve(value);
    if (!object || typeof object !== 'object' || object.isSponsored === true) return;
    const wrapper = object.$type === wrapperType ? object : null;
    if (wrapper) object = field(wrapper, 'value');
    if (!object || object.$type !== updateType || object.resharedUpdate || object['*resharedUpdate']
      || object.isSponsored === true || object.lifecycleState && object.lifecycleState !== 'PUBLISHED') return;
    const metadata = field(object, 'updateMetadata');
    const urn = urnIdentity(metadata?.urn ?? object.urn ?? wrapper?.urn);
    if (!urn) return;
    const id = `${urn[1]}:${urn[2]}`;
    for (const declaredUrn of [metadata?.urn, object.urn, wrapper?.urn]) {
      if (declaredUrn === undefined) continue;
      const identity = urnIdentity(declaredUrn);
      if (!identity || `${identity[1]}:${identity[2]}` !== id) return;
    }
    const canonical = `https://www.linkedin.com/feed/update/urn:li:${id}/`;
    const declared = wrapper?.permalink ?? object.permalink ?? object.url;
    if (declared !== undefined) {
      const identity = ctx.identity(declared);
      if (identity?.platform !== 'linkedin' || identity.id !== id) return;
    }
    const actor = field(object, 'actor');
    const actorUrl = actor?.navigationContext?.actionTarget ?? actor?.navigationUrl ?? actor?.url ?? actor?.profileUrl;
    const author = actorUrl === undefined ? null : ctx.profileUrlAuthor('linkedin', actorUrl);
    if (actorUrl !== undefined && !author) return;
    const commentary = field(object, 'commentary');
    const body = typeof commentary?.text === 'object' ? commentary.text?.text : commentary?.text;
    ctx.add(typeof declared === 'string' ? declared : canonical, 'embedded-json', {
      author, text: body,
      publishedAt: timestamp(metadata?.publishedAt ?? metadata?.createdAt ?? object.publishedAt ?? object.createdAt ?? object.created?.time),
      media: mediaOf(field(object, 'content')),
    });
  }

  ctx.walk(root, object => {
    if ([updateType, wrapperType].includes(object.$type)) {
      if (object === root?.data) update(object);
      return false;
    }
    for (const key of ['elements', '*elements']) {
      if (!Array.isArray(object[key])) continue;
      ctx.walk(object[key].slice(0, 10000).map(value => ({ value })), holder => {
        if (Array.isArray(holder)) return;
        update(holder.value);
        return false;
      });
    }
  }, key => key === 'included');
}

module.exports = { read };
