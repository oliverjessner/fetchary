'use strict';

const { abortable } = require('./http');

const MAX_POST_RESPONSES = 16;
const MAX_REQUEST_RECORDS = 10000;
const DEFAULT_MAX_BYTES = 45 * 1024 * 1024;
const tikTokHost = hostname => hostname === 'tiktok.com' || hostname.endsWith('.tiktok.com');
const linkedInHost = hostname => hostname === 'linkedin.com' || hostname.endsWith('.linkedin.com');
const jsonType = value => /^(?:application|text)\/(?:[a-z0-9!#$&^_.+-]+\+)?json(?:\s*;|$)/i.test(String(value || '').trim());

function postResponseMatcher(options) {
  if (options.capturePostResponses !== true) return () => false;
  let platform;
  try {
    const target = new URL(options.url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.port) return () => false;
    if (tikTokHost(target.hostname) && /^\/@[A-Za-z0-9._]+\/?$/.test(target.pathname)) platform = 'tiktok';
    if (linkedInHost(target.hostname) && /^\/(?:in|company|school|showcase)\/[^/]+(?:\/(?:posts|recent-activity)(?:\/all)?)?\/?$/.test(target.pathname)) platform = 'linkedin';
    if (!platform) return () => false;
  } catch { return () => false; }
  return (value, status, contentType) => {
    if (!Number.isInteger(status) || status < 200 || status >= 300 || !jsonType(contentType)) return false;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port && (platform === 'tiktok'
        ? tikTokHost(url.hostname) && url.pathname === '/api/post/item_list/'
        : linkedInHost(url.hostname) && /^\/voyager\/api\/(?:graphql|feed\/updates)\/?$/.test(url.pathname));
    } catch { return false; }
  };
}

function createPostResponseCollector(options) {
  const postResponses = [];
  const matches = postResponseMatcher(options);
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_BYTES;
  let retainedBytes = 0;
  return {
    postResponses,
    add(url, status, contentType, body) {
      if (postResponses.length >= MAX_POST_RESPONSES || !matches(url, status, contentType)) return;
      const bytes = Buffer.isBuffer(body) ? body : typeof body === 'string' ? Buffer.from(body) : null;
      if (!bytes?.length || bytes.length > maxBytes - retainedBytes) return;
      let root;
      try { root = JSON.parse(bytes.toString('utf8')); } catch { return; }
      if (!root || typeof root !== 'object' || Array.isArray(root)) return;
      retainedBytes += bytes.length;
      postResponses.push(root);
    },
  };
}

async function observeNativeResponses(page, options, fail) {
  if (typeof page.createCDPSession !== 'function') throw new Error('native browser transport requires a CDP session');
  const closing = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, closing.signal]) : closing.signal;
  signal.throwIfAborted();
  const pendingSession = Promise.resolve().then(() => page.createCDPSession()).then(async created => {
    if (signal.aborted) { try { await created?.detach?.(); } catch {} }
    return created;
  });
  const session = await abortable(pendingSession, signal);
  if (!session || ['on', 'off', 'send', 'detach'].some(name => typeof session[name] !== 'function')) {
    try { await session?.detach?.(); } catch {}
    throw new Error('native browser transport requires a CDP session');
  }
  const requests = new Map();
  const ignored = new Set();
  const pending = new Set();
  const collector = createPostResponseCollector(options);
  const matches = postResponseMatcher(options);
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_BYTES;
  let transferred = 0;
  let closed = false;
  let failure;
  function report(error) {
    if (closed || failure || signal.aborted) return;
    failure = error;
    fail(error);
  }
  function account(record, length) {
    if (!Number.isFinite(length) || length <= 0 || closed || failure || signal.aborted) return;
    record.bytes += length;
    transferred += length;
    options.observeResource?.({ phase: 'response', bytes: length });
    if (record.bytes > maxBytes) report(new Error('response exceeds maxResponseBytes'));
    else if (transferred > maxBytes * 4) report(new Error('browser resource budget exceeded'));
  }
  const receivedRequest = event => {
    if (closed || failure || signal.aborted || ignored.has(event.requestId)) return;
    if (event.type === 'EventSource') return report(new Error('native browser capture does not support EventSource streams'));
    if (!requests.has(event.requestId) && requests.size + ignored.size >= MAX_REQUEST_RECORDS) return report(new Error('browser request metadata budget exceeded'));
    requests.set(event.requestId, { url: event.request?.url, type: event.type, bytes: 0, status: null, mime: null });
    options.observeResource?.({ phase: 'request' });
  };
  const receivedResponse = event => {
    const record = requests.get(event.requestId);
    if (!record || closed || failure || signal.aborted) return;
    const response = event.response || {};
    record.url = response.url || record.url;
    record.type = event.type || record.type;
    record.status = response.status;
    record.mime = response.mimeType;
    for (const [name, value] of Object.entries(response.headers || {})) {
      if (name.toLowerCase() === 'content-type' && !record.mime) record.mime = value;
      if (name.toLowerCase() === 'content-length' && /^\d+$/.test(String(value).trim()) && Number(value) > maxBytes) {
        report(new Error('response exceeds maxResponseBytes'));
      }
    }
    if (/^text\/event-stream(?:\s*;|$)/i.test(String(record.mime || '').trim())) report(new Error('native browser capture does not support EventSource streams'));
  };
  const receivedData = event => {
    const record = requests.get(event.requestId);
    if (record) account(record, event.dataLength);
  };
  const finished = event => {
    if (ignored.delete(event.requestId)) return;
    const record = requests.get(event.requestId);
    requests.delete(event.requestId);
    if (!record || closed || failure || signal.aborted || !['XHR', 'Fetch'].includes(record.type)
      || collector.postResponses.length + pending.size >= MAX_POST_RESPONSES || !matches(record.url, record.status, record.mime)) return;
    const task = (async () => {
      let response;
      try { response = await abortable(session.send('Network.getResponseBody', { requestId: event.requestId }), signal); }
      catch { return; } // A body evicted from Chromium's bounded buffer is unavailable.
      if (closed || failure || signal.aborted || typeof response?.body !== 'string') return;
      // Fill a missing final data event without counting previously observed bytes twice.
      const encoding = response.base64Encoded ? 'base64' : 'utf8';
      account(record, Math.max(0, Buffer.byteLength(response.body, encoding) - record.bytes));
      if (!failure && !signal.aborted) collector.add(record.url, record.status, record.mime, Buffer.from(response.body, encoding));
    })();
    pending.add(task);
    task.finally(() => pending.delete(task)).catch(() => {});
  };
  const failed = event => {
    const wasIgnored = ignored.delete(event.requestId);
    requests.delete(event.requestId);
    if (wasIgnored || event.canceled || event.blockedReason || event.corsErrorStatus) return;
    report(new Error('native browser resource request failed'));
  };
  const webSocketCreated = () => report(new Error('native browser capture does not support WebSockets'));
  const listeners = [
    ['Network.requestWillBeSent', receivedRequest], ['Network.responseReceived', receivedResponse],
    ['Network.dataReceived', receivedData], ['Network.loadingFinished', finished], ['Network.loadingFailed', failed],
    ['Network.webSocketCreated', webSocketCreated],
  ];
  async function close() {
    if (closed) return;
    closed = true;
    closing.abort();
    for (const [name, listener] of listeners) session.off(name, listener);
    requests.clear();
    ignored.clear();
    try { await session.detach(); } catch {}
    await Promise.allSettled([...pending]);
  }
  for (const [name, listener] of listeners) session.on(name, listener);
  try {
    await abortable(session.send('Network.enable', {
      maxTotalBufferSize: Math.min(maxBytes * 4, 0x7fffffff), maxResourceBufferSize: Math.min(maxBytes, 0x7fffffff),
    }), signal);
    await abortable(session.send('Network.setBypassServiceWorker', { bypass: true }), signal);
    if (typeof page.setCacheEnabled === 'function') await abortable(page.setCacheEnabled(false), signal);
  } catch (error) {
    await close();
    throw error;
  }
  return {
    postResponses: collector.postResponses,
    async flush() {
      signal.throwIfAborted();
      while (pending.size) await abortable(Promise.all([...pending]), signal);
      signal.throwIfAborted();
      if (failure) throw failure;
    },
    close,
    ignore(requestId) {
      if (closed || requestId === undefined || requestId === null) return;
      if (!ignored.has(requestId) && !requests.has(requestId) && requests.size + ignored.size >= MAX_REQUEST_RECORDS) return report(new Error('browser request metadata budget exceeded'));
      ignored.add(requestId);
      requests.delete(requestId);
    },
  };
}

module.exports = { observeNativeResponses, createPostResponseCollector };
