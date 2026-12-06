'use strict';

function family(url) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (['instagram.com', 'www.instagram.com'].includes(url.hostname)) return 'instagram';
  if (['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net'].includes(url.hostname)) return 'threads';
  return null;
}

// Meta's optional analytics upload can contain multipart blobs whose exact
// bytes Chromium does not expose. Abort this known telemetry before reading or
// forwarding it; profile/API requests still use the complete guarded transport.
function isOptionalMetaTelemetry(request, pageUrl) {
  try {
    if (request.isNavigationRequest() || request.method() !== 'POST'
      || !['xhr', 'fetch', 'ping'].includes(request.resourceType?.())) return false;
    const source = family(new URL(pageUrl));
    const target = new URL(request.url());
    return source !== null && source === family(target) && /^\/ajax\/bz\/?$/.test(target.pathname);
  } catch { return false; }
}

module.exports = { isOptionalMetaTelemetry };
