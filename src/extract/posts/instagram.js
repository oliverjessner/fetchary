'use strict';

const timelineKeys = new Set(['edge_owner_to_timeline_media',
  'xdt_api__v1__feed__user_timeline_graphql_connection', 'polaris_ordered_timeline_connection']);
const directKeys = new Set(['shortcode_media', 'xdt_shortcode_media', 'xig_polaris_media']);
const ignoredKeys = new Set(['edge_user_to_photos_of_you', 'edge_saved_media', 'edge_chaining',
  'suggested_users', 'suggestedusers', 'related_profiles', 'relatedprofiles', 'reels_media']);
const code = value => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value) ? value : null;

function read(root, ctx) {
  function mediaReferences(post) {
    const media = [];
    const sidecar = Array.isArray(post.carousel_media) ? post.carousel_media
      : Array.isArray(post.edge_sidecar_to_children?.edges) ? post.edge_sidecar_to_children.edges.slice(0, 64).map(edge => edge?.node) : null;
    for (const item of (sidecar?.length ? sidecar : [post]).slice(0, 64)) {
      if (!item || typeof item !== 'object') continue;
      const video = ctx.bestVariant([
        ...(Array.isArray(item.video_versions) ? item.video_versions : []),
        { url: item.video_url, width: item.dimensions?.width, height: item.dimensions?.height },
      ]);
      if (video) { ctx.mediaAdd(media, 'video', video); continue; }
      const image = ctx.bestVariant([
        ...(Array.isArray(item.image_versions2?.candidates) ? item.image_versions2.candidates : []),
        ...(Array.isArray(item.display_resources) ? item.display_resources.map(value => ({
          url: value?.src, width: value?.config_width, height: value?.config_height,
        })) : []),
        { url: item.display_url ?? item.display_src ?? item.thumbnail_src,
          width: item.dimensions?.width, height: item.dimensions?.height },
      ]);
      ctx.mediaAdd(media, 'image', image);
    }
    let fallback = false;
    if (!media.length && typeof post.display_uri === 'string') {
      let path;
      try {
        path = new URL(post.display_uri, ctx.base).pathname;
        try { path = decodeURIComponent(path); } catch {}
      } catch {}
      if (path && !/\.(?:mp4|m4v|webm|mov|avi|mkv|ogv|mpeg|mpg|3gp|m3u8|mpd)$/i.test(path)) {
        ctx.mediaAdd(media, 'image', post.display_uri);
        fallback = media.length > 0;
      }
    }
    return { media, fallback };
  }

  function post(node, timelineAuthor = null) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const shortcode = code(node.shortcode ?? node.code);
    if (!shortcode || node.shortcode !== undefined && node.code !== undefined && node.shortcode !== node.code) return;
    const owner = ctx.profileAuthor('instagram', node.owner?.username);
    const user = ctx.profileAuthor('instagram', node.user?.username);
    if (owner && user && owner !== user) return;
    const author = owner || user || timelineAuthor;
    if (timelineAuthor && author !== timelineAuthor) return;

    const declared = node.permalink;
    let url;
    if (declared !== undefined) {
      const identity = ctx.identity(declared);
      if (identity?.platform !== 'instagram' || identity.id !== shortcode) return;
      url = declared;
    } else {
      const requested = ctx.target.platform === 'instagram' && ctx.target.kind === 'post' && ctx.target.id === shortcode
        ? ctx.target.url : null;
      url = requested || `https://www.instagram.com/${node.product_type === 'clips' ? 'reel' : 'p'}/${shortcode}/`;
    }
    const caption = typeof node.caption === 'string' ? node.caption : node.caption?.text;
    const legacyCaption = Array.isArray(node.edge_media_to_caption?.edges)
      ? node.edge_media_to_caption.edges.find(edge => typeof edge?.node?.text === 'string')?.node.text : null;
    const attachments = mediaReferences(node);
    ctx.add(url, 'embedded-json', {
      author, text: caption ?? legacyCaption,
      publishedAt: node.taken_at_timestamp ?? node.taken_at,
      media: attachments.media, mediaFallback: attachments.fallback,
    });
  }

  function timeline(connection, author) {
    if (!Array.isArray(connection?.edges)) return;
    const edges = connection.edges;
    ctx.walk(edges, edge => {
      if (edge === edges) return;
      if (!Array.isArray(edge)) post(edge.node, author);
      return false;
    });
  }

  // Only named profile connections and direct-media roots establish post context.
  // Media-shaped recommendation objects and nested carousel children are not posts.
  ctx.walk(root, object => {
    if (Array.isArray(object)) return;
    for (const key of timelineKeys) if (object[key] && typeof object[key] === 'object') {
      const author = key === 'xdt_api__v1__feed__user_timeline_graphql_connection'
        ? null : ctx.profileAuthor('instagram', object.username);
      timeline(object[key], author);
    }
    for (const key of ['shortcode_media', 'xdt_shortcode_media']) if (object[key]) post(object[key]);
    if (object.xig_polaris_media?.if_not_gated_logged_out) post(object.xig_polaris_media.if_not_gated_logged_out);
  }, key => timelineKeys.has(key) || directKeys.has(key) || ignoredKeys.has(key.toLowerCase()));
}

module.exports = { read };
