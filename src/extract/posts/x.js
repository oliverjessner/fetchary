'use strict';

const screenName = value => typeof value === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(value) ? value.toLowerCase() : null;
const statusId = value => typeof value === 'string' && /^[1-9]\d*$/.test(value) ? value : null;
const moduleId = value => typeof value === 'string' && /^(?:profile-conversation|homeConversation|conversationthread)-[1-9]\d*$/.test(value) ? value : null;

function createdAt(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([A-Z][a-z]{2}) (\d{2}) (\d{2}):(\d{2}):(\d{2}) \+0000 (\d{4})$/);
  if (!match) return null;
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(match[1]);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getUTCMonth() !== month || date.getUTCDate() !== Number(match[2])
    || date.getUTCHours() !== Number(match[3]) || date.getUTCMinutes() !== Number(match[4])
    || date.getUTCSeconds() !== Number(match[5]) || date.getUTCFullYear() !== Number(match[6])) return null;
  return date.toISOString();
}

function read(root, ctx) {
  function tweet(result) {
    if (result?.__typename === 'TweetWithVisibilityResults') result = result.tweet;
    if (!result || typeof result !== 'object' || result.tombstone
      || result.__typename && result.__typename !== 'Tweet') return;
    const legacy = result.legacy;
    if (!legacy || typeof legacy !== 'object'
      || legacy.retweeted_status_result || legacy.retweeted_status_id_str || result.retweeted_status_result
      || legacy.in_reply_to_status_id_str || legacy.in_reply_to_status_id || legacy.in_reply_to_user_id_str) return;
    const id = statusId(result.rest_id ?? legacy.id_str);
    const user = result.core?.user_results?.result;
    const author = screenName(user?.core?.screen_name ?? user?.legacy?.screen_name);
    if (!id || !author || legacy.id_str && legacy.id_str !== id
      || user?.rest_id && legacy.user_id_str && user.rest_id !== legacy.user_id_str) return;
    const url = `https://x.com/${author}/status/${id}`;
    const declared = result.permalink ?? result.url;
    if (declared !== undefined) {
      const identity = ctx.identity(declared);
      if (identity?.platform !== 'x' || identity.id !== id || identity.author && identity.author !== author) return;
    }
    const media = [];
    const items = legacy.extended_entities?.media ?? legacy.entities?.media;
    for (const item of (Array.isArray(items) ? items : []).slice(0, 64)) {
      if (!item || item.source_status_id_str && item.source_status_id_str !== id) continue;
      if (['video', 'animated_gif'].includes(item.type)) {
        const variants = (Array.isArray(item.video_info?.variants) ? item.video_info.variants : [])
          .filter(variant => typeof variant?.content_type === 'string' && /^video\//.test(variant.content_type))
          .sort((a, b) => (Number.isFinite(b.bitrate) ? b.bitrate : 0) - (Number.isFinite(a.bitrate) ? a.bitrate : 0));
        let selected = false;
        for (const variant of variants) {
          const before = media.length;
          ctx.mediaAdd(media, 'video', variant.url);
          if (media.length > before) { selected = true; break; }
        }
        if (selected) continue;
      }
      if (['photo', 'video', 'animated_gif'].includes(item.type)) ctx.mediaAdd(media, 'image', item.media_url_https ?? item.media_url);
    }
    const note = result.note_tweet?.note_tweet_results?.result?.text;
    ctx.add(typeof declared === 'string' ? declared : url, 'embedded-json', {
      author, text: typeof note === 'string' && note.trim() ? note : legacy.full_text ?? legacy.text,
      publishedAt: createdAt(legacy.created_at), media,
    });
  }

  function item(value, parentModule) {
    if (!value || typeof value !== 'object' || typeof value.entryId !== 'string') return;
    const content = value.content ?? value.item;
    const item = content?.itemContent;
    if (!item || content.promotedMetadata || item.promotedMetadata
      || item.itemType && item.itemType !== 'TimelineTweet'
      || item.socialContext?.contextType && item.socialContext.contextType !== 'Pin') return;
    const result = item.tweet_results?.result;
    const exposed = result?.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    const id = statusId(exposed?.rest_id ?? exposed?.legacy?.id_str);
    if (!id || value.entryId !== `tweet-${id}` && (!parentModule || value.entryId !== `${parentModule}-tweet-${id}`)) return;
    tweet(result);
  }

  function entries(values, parentModule) {
    ctx.walk(values, value => {
      if (Array.isArray(value)) return;
      if (parentModule) item(value, parentModule);
      else entry(value);
      return false;
    });
  }

  function entry(value) {
    if (!value || typeof value !== 'object') return;
    const parentModule = moduleId(value.entryId);
    if (!parentModule) { item(value); return; }
    const content = value.content;
    if (content?.entryType !== 'TimelineTimelineModule' || content.promotedMetadata || !Array.isArray(content.items)) return;
    entries(content.items, parentModule);
  }

  ctx.walk(root, object => {
    if (!Array.isArray(object.instructions)) return;
    ctx.walk(object.instructions, instruction => {
      if (Array.isArray(instruction)) return;
      if (instruction.type === 'TimelineAddEntries' && Array.isArray(instruction.entries)) {
        entries(instruction.entries);
      } else if (instruction.type === 'TimelineAddToModule' && Array.isArray(instruction.moduleItems)) {
        const parentModule = moduleId(instruction.moduleEntryId);
        if (parentModule) entries(instruction.moduleItems, parentModule);
      } else if (['TimelinePinEntry', 'TimelineReplaceEntry'].includes(instruction.type)) entry(instruction.entry);
      return false;
    });
    return false;
  }, key => ['quoted_status_result', 'retweeted_status_result', 'tweet_results'].includes(key));

  if (ctx.target?.platform === 'x' && ctx.target.kind === 'post') {
    tweet(root?.data?.tweetResult?.result ?? root?.data?.tweet_results?.result);
  }
}

module.exports = { read };
