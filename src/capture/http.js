'use strict';

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { validateRemoteUrl } = require('../utils/url');
const { FetcharyFetchError, FetcharyValidationError } = require('../errors');
const { ensureLinkedInOperation } = require('./linkedin');
const { isLinkedInUrl } = require('./linkedin-response');
// Only sockets established by this transport enter these pools. Keep trusted
// local development and unverified TLS separate from their strict counterparts.
const agents = new Map([false, true].map(trusted => [trusted, {
  http: new http.Agent({ keepAlive: true, maxSockets: 16 }),
  https: new https.Agent({ keepAlive: true, maxSockets: 16, rejectUnauthorized: true }),
  httpsInsecure: new https.Agent({ keepAlive: true, maxSockets: 16, rejectUnauthorized: false }),
}]));

function abortable(promise, signal) {
  const pending = Promise.resolve(promise);
  if (signal.aborted) {
    // The operation may already have started before this helper was called.
    // Observe its eventual failure even though the caller sees cancellation.
    pending.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function readBody(response, maxBytes, signal, observe) {
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('response exceeds maxResponseBytes');
  const chunks = [];
  let length = 0;
  function append(value) {
    const chunk = Buffer.from(value);
    length += chunk.length;
    observe?.({ phase: 'response', bytes: chunk.length });
    if (length > maxBytes) throw new Error('response exceeds maxResponseBytes');
    chunks.push(chunk);
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const part = await abortable(reader.read(), signal);
        if (part.done) break;
        append(part.value);
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  } else if (response.body) {
    for await (const chunk of response.body) {
      signal.throwIfAborted();
      append(chunk);
    }
  } else {
    const body = Buffer.from(await abortable(response.arrayBuffer(), signal));
    append(body);
  }
  return Buffer.concat(chunks, length);
}

function nativeResponse(target, options, signal, addresses) {
  return new Promise((resolve, reject) => {
    const transport = target.protocol === 'https:' ? https : http;
    const agentName = target.protocol === 'https:' ? options.insecure !== false ? 'httpsInsecure' : 'https' : 'http';
    const lookup = addresses && ((hostname, settings, callback) => settings.all
      ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family));
    const request = transport.request(target, { method: options.method || 'GET', headers: options.headers, signal,
      ...(lookup ? { lookup } : {}), rejectUnauthorized: options.insecure === false,
      agent: agents.get(Boolean(options.allowPrivateNetwork))[agentName] }, response => {
      const headers = new Headers();
      for (let i = 0; i < response.rawHeaders.length; i += 2) headers.append(response.rawHeaders[i], response.rawHeaders[i+1]);
      let body = response;
      const encoding = headers.get('content-encoding');
      if (/^(gzip|deflate|br)$/i.test(encoding || '')) {
        const decoder = encoding.toLowerCase() === 'br' ? zlib.createBrotliDecompress() : encoding.toLowerCase() === 'gzip' ? zlib.createGunzip() : zlib.createInflate();
        response.on('error', error => decoder.destroy(error));
        body = response.pipe(decoder);
      }
      resolve({ status: response.statusCode, headers, body, url: target.href,
        close: () => { body.destroy(); response.destroy(); } });
    });
    request.on('error', reject);
    if (options.body) request.write(options.body);
    request.end();
  });
}

async function readResource(url, options, maxBytes = options.maxResponseBytes) {
  maxBytes = Math.min(maxBytes, options.maxResponseBytes);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('request timed out')), options.timeout);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  let response;
  try {
    let headers = new Headers(options.headers);
    if (options.headerOrigin && new URL(url).origin !== options.headerOrigin) {
      for (const name of options.scopedHeaderNames || []) headers.delete(name);
    }
    headers.set('user-agent', options.userAgent);
    headers.set('accept-encoding', 'identity');
    let target = url;
    let method = options.method || 'GET';
    let body = options.body;
    for (let redirects = 0; redirects <= 10; redirects++) {
      signal.throwIfAborted();
      const checked = await abortable(validateRemoteUrl(target, options), signal);
      if (options.cookieJar) {
        // Recompute on every redirect. A cookie is not an origin-wide header:
        // its host, path, Secure flag and expiration all constrain delivery.
        const value = options.cookieJar.allows(checked.url)
          ? options.cookieHeaderFromBrowser ? headers.get('cookie') : options.cookieJar.header(checked.url) : '';
        headers.delete('cookie');
        if (value) headers.set('cookie', value);
      }
      const operation = ensureLinkedInOperation(options, checked.url.href);
      const coordinated = operation && isLinkedInUrl(checked.url.href);
      let payload;
      const send = async requestSignal => {
        // Waiting for the shared lane is part of the operation deadline, rather
        // than the timeout of a request which has not been sent yet.
        if (coordinated) clearTimeout(timer);
        const requestTimer = coordinated ? setTimeout(() => controller.abort(new Error('request timed out')), options.timeout) : null;
        try {
          options.observeResource?.({ phase: 'request' });
          response = await abortable(options.fetch
            ? options.fetch(checked.url.href, { headers: Object.fromEntries(headers), redirect: 'manual', signal: requestSignal, method, ...(body ? { body } : {}) })
            : nativeResponse(checked.url, { headers: Object.fromEntries(headers), method, body, allowPrivateNetwork: options.allowPrivateNetwork, insecure: options.insecure }, requestSignal, checked.addresses), requestSignal);
          if (!response || !Number.isInteger(response.status)) throw new Error('fetch returned an invalid response');
          if (!coordinated) return response;
          const responseHeaders = response.headers instanceof Headers ? response.headers : new Headers();
          payload = await abortable(readBody({ body: response.body, arrayBuffer: () => response.arrayBuffer(), headers: responseHeaders }, maxBytes, requestSignal, options.observeResource), requestSignal);
          return { body: payload, url: response.url || checked.url.href, status: response.status, headers: responseHeaders,
            document: !options.cookieHeaderFromBrowser || options.linkedInDocument === true };
        } finally {
          if (requestTimer) clearTimeout(requestTimer);
          if (coordinated) { response?.close?.(); await response?.body?.cancel?.().catch(() => {}); }
        }
      };
      if (coordinated) { clearTimeout(timer); await operation.request(checked.url.href, signal, send); }
      else await send(signal);
      if (!response || !Number.isInteger(response.status)) throw new Error('fetch returned an invalid response');
      if (response.url && response.url !== checked.url.href) await abortable(validateRemoteUrl(response.url, options), signal);
      // Apply response cookies before computing the next redirect's header.
      // Chromium owns response/JS cookies for intercepted browser requests;
      // its outgoing header must never be replaced with this HTTP snapshot.
      if (!options.cookieHeaderFromBrowser) options.cookieJar?.storeFromResponse(response.url || checked.url, response.headers);
      const location = response.headers?.get?.('location');
      if (options.followRedirects !== false && [301,302,303,307,308].includes(response.status) && location) {
        const next = new URL(location, checked.url);
        if (next.origin !== checked.url.origin) {
          for (const name of new Set(['authorization','cookie','proxy-authorization', ...(options.scopedHeaderNames || [])])) headers.delete(name);
        }
        if (response.status === 303 || ([301,302].includes(response.status) && method === 'POST')) { method = 'GET'; body = undefined; }
        response.close?.(); await response.body?.cancel?.().catch(() => {});
        target = next.href;
        continue;
      }
      if (options.followRedirects !== false && (response.status < 200 || response.status >= 300)) throw new FetcharyFetchError(`fetch failed with HTTP ${response.status}`, { url, status: response.status });
      const responseHeaders = response.headers instanceof Headers ? response.headers : new Headers();
      payload ??= await abortable(readBody({ body: response.body, arrayBuffer: () => response.arrayBuffer(), headers: responseHeaders }, maxBytes, signal, options.observeResource), signal);
      signal.throwIfAborted();
      return { body: payload, url: response.url || checked.url.href, status: response.status, headers: responseHeaders,
        contentType: responseHeaders.get('content-type') || null };
    }
    throw new Error('too many redirects');
  } catch (cause) {
    if (cause instanceof FetcharyFetchError || cause instanceof FetcharyValidationError) throw cause;
    throw new FetcharyFetchError(`could not fetch ${url}: ${cause.message}`, { url, cause });
  } finally {
    clearTimeout(timer);
    response?.close?.();
    await response?.body?.cancel?.().catch(() => {});
  }
}

function decodeBody(body, contentType) {
  const charset = contentType?.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1]
    || body.toString('ascii', 0, 2048).match(/<meta\b[^>]*charset\s*=\s*["']?([^\s"'/>;]+)/i)?.[1] || 'utf-8';
  try { return new TextDecoder(charset).decode(body); } catch { return body.toString('utf8'); }
}

async function captureHttp(options) {
  const response = await readResource(options.url, options, options.maxResponseBytes);
  return {
    requestedUrl: options.url, rawFinalUrl: response.url, status: response.status, contentType: response.contentType,
    rawBody: response.body, rawHtml: decodeBody(response.body, response.contentType), rawCapturedAt: new Date().toISOString(),
    etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified'),
    replayHeaders: Object.fromEntries(['content-type', 'content-security-policy', 'referrer-policy'].filter(name => response.headers.has(name)).map(name => [name, response.headers.get(name)])),
    cacheable: response.status !== 206 && !response.headers.get('content-range') && !response.headers.get('set-cookie')
      && !/\b(?:private|no-store|no-cache)\b/i.test(response.headers.get('cache-control') || ''),
  };
}

module.exports = { captureHttp, readResource, decodeBody, abortable };
