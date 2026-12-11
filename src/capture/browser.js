'use strict';

const { validateRemoteUrl } = require('../utils/url');
const { readResource, abortable, decodeBody } = require('./http');
const { createNativeProxy } = require('./native-proxy');
const { observeNativeResponses, createPostResponseCollector } = require('./native-responses');
const { guardNativeTargets } = require('./native-targets');
const { FetcharyBrowserError } = require('../errors');
const { browserInstallHint } = require('./browser-install');
const { launchBrowser } = require('./browser-runtime');
const { browserRequestBodies } = require('./browser-request-body');
const { ensureLinkedInOperation } = require('./linkedin');
const { isLinkedInUrl, isOptionalLinkedInTelemetry } = require('./linkedin-response');
const { isOptionalMetaTelemetry } = require('./meta-telemetry');
const { applyBrowserProfile } = require('../profiles/browser');
const { createConsentHandler } = require('./consent');
const { discoverVendors, prepareVendorPage, dismissVendorOverlays, prepareVendorSnapshot } = require('../vendors');

function browserError(message, options, cause, phase) {
  if (cause instanceof FetcharyBrowserError) return cause;
  if (phase === 'launch') message += browserInstallHint(cause);
  // Report bounded-resource failures without echoing subresource URLs, which
  // can contain signed query strings or other credentials.
  let failure = cause;
  for (let depth = 0; failure && depth < 8; depth++, failure = failure.cause) {
    if (/^(?:response|rendered HTML) exceeds maxResponseBytes/.test(failure.message || '')) {
      message += `: ${phase === 'resource' ? 'browser resource' : 'response or rendered HTML'} exceeds maxResponseBytes (${options.maxResponseBytes} bytes); increase --max-response-bytes (library: maxResponseBytes)`;
      break;
    }
    if (failure.message === 'browser resource budget exceeded') {
      message += `: browser resource budget exceeded (${options.maxResponseBytes * 4} bytes)`;
      break;
    }
  }
  return new FetcharyBrowserError(message, {
    url: options.url,
    phase,
    status: cause?.status,
    ...(cause?.linkedin ? { linkedin: cause.linkedin } : {}),
    cause,
  });
}

async function waitAfterLoad(page, options, vendors) {
  const dismissedOverlays = [];
  const prepared = new Set();
  const deadline = Date.now() + options.waitAfterLoadMs;
  const consent = createConsentHandler({ ...options, deadline });
  const vendorConsent = options.consent == null || options.consent === 'reject';
  const activeVendors = vendorConsent ? vendors : vendors.map(vendor => ({ ...vendor,
    overlays: vendor.overlays.filter(overlay => !overlay.id.endsWith('-cookie-consent')) }));
  do {
    options.signal?.throwIfAborted();
    const currentUrl = typeof page.url === 'function' ? page.url() : options.url;
    const hasVendorConsent = vendorConsent && vendors.some(vendor => vendor.matches(currentUrl)
      && vendor.overlays.some(overlay => overlay.id.endsWith('-cookie-consent')));
    if (hasVendorConsent && !options.passiveTrackerCapture) await consent.scan(page, { interact: false });
    const dismissed = await dismissVendorOverlays(page, currentUrl, dismissedOverlays, activeVendors);
    dismissedOverlays.push(...dismissed);
    if (!options.passiveTrackerCapture) await consent.scan(page, { externalAction: dismissed.some(id => id.endsWith('-cookie-consent')) ? 'reject' : undefined });
    await prepareVendorSnapshot(page, typeof page.url === 'function' ? page.url() : options.url, prepared, vendors);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
  } while (true);
  // The last native click can finish at the deadline. Verify its resulting
  // document without starting another action or extending the wait budget.
  if (!options.passiveTrackerCapture) await consent.scan(page, { interact: false });
  return { dismissedOverlays, consent: consent.result() };
}

class BrowserCapture {
  constructor(options = {}) {
    this.getVendors = options.getVendors || discoverVendors;
    this.launch = options.launch || launchBrowser;
    this.browserPool = new Map();
    this.browserRecords = new Set();
  }

  async _getBrowser(options) {
    // Language and certificate policy are browser-wide launch settings. Pages
    // with different values cannot share a browser process.
    const native = options.browserTransport === 'native' && !options.passiveTrackerCapture;
    const key = JSON.stringify([options.browserLanguage || null, options.insecure !== false]);
    let record = native ? null : this.browserPool.get(key);
    if (!record) {
      record = { browser: null, claimed: false, closed: false, controller: new AbortController() };
      this.browserRecords.add(record);
      if (!native) this.browserPool.set(key, record);
      record.promise = Promise.resolve()
        // Puppeteer's launch signal owns the entire process, including after
        // launch. Guarded captures share that process but cancel only their own
        // page/context; native captures have a dedicated process and proxy.
        .then(() => this.launch({ headless: true, acceptInsecureCerts: options.insecure !== false, timeout: options.timeout, signal: native ? options.signal : record.controller.signal, args: ['--disable-background-networking', '--disable-quic', `--proxy-server=${native ? options.nativeProxyUrl : 'http://127.0.0.1:9'}`, '--proxy-bypass-list=<-loopback>', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', ...(options.browserLanguage ? [`--lang=${options.browserLanguage}`] : [])] }))
        .then(browser => { record.browser = browser; return browser; })
        .catch(cause => {
          if (this.browserPool.get(key) === record) this.browserPool.delete(key);
          this.browserRecords.delete(record);
          throw browserError('could not launch Chromium', options, cause, 'launch');
        });
    }
    const browser = await record.promise;
    if (typeof browser.createBrowserContext !== 'function') {
      // Legacy custom launchers without contexts receive a dedicated process
      // for each capture, so no independent captures can share browser state.
      if (record.claimed) return this._getBrowser(options);
      record.claimed = true;
      if (this.browserPool.get(key) === record) this.browserPool.delete(key);
    }
    return browser;
  }

  async capture(options) {
    const linkedInOperation = ensureLinkedInOperation(options, options.url);
    if (linkedInOperation) options = { ...options, signal: linkedInOperation.signal(options.signal) };
    const native = options.browserTransport === 'native' && !options.passiveTrackerCapture;
    const vendors = options.passiveTrackerCapture ? [] : this.getVendors();
    await validateRemoteUrl(options.url, options);
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(new Error('browser capture timed out')),
      linkedInOperation ? Math.max(1, linkedInOperation.deadline - Date.now()) : options.timeout + options.waitAfterLoadMs);
    const abort = () => { page?.close().catch(() => {}); };
    signal.addEventListener('abort', abort, { once: true });
    let requestError;
    let transferred = 0;
    const activeRequests = new Set();
    let page;
    let requestBodies;
    let nativeProxy;
    let nativeResponses;
    let nativeTargets;
    const postCollector = createPostResponseCollector(options);
    let context;
    let browser;
    let navigation;
    let navigationCapturedAt;
    let guardedDocument;
    const leases = new Map();
    const observedNativeResponses = new WeakSet();
    const releasingLeases = new Set();
    const releaseLease = lease => {
      const task = lease.finish(lease.failed).catch(error => { requestError ||= error; controller.abort(error); });
      releasingLeases.add(task);
      task.finally(() => releasingLeases.delete(task)).catch(() => {});
    };
    let suppliedDocument = false;
    const checkRequestErrors = () => {
      if (requestError) throw browserError(`browser resource request failed for ${options.url}`, options, requestError, 'resource');
    };
    try {
      signal.throwIfAborted();
      if (native) {
        if (new URL(options.url).protocol !== 'https:') throw browserError('native browser transport requires HTTPS', options, undefined, 'navigation');
        nativeProxy = await createNativeProxy({ ...options, signal });
      }
      browser = await abortable(this._getBrowser({ ...options, signal, nativeProxyUrl: nativeProxy?.url }), signal).catch(cause => {
        throw browserError('could not launch Chromium', options, cause, 'launch');
      });
      try {
        if (typeof browser.createBrowserContext === 'function') {
          // Retain cleanup even when a custom context creation finishes after
          // cancellation has already returned control to the caller.
          const pendingContext = Promise.resolve(browser.createBrowserContext()).then(created => {
            if (signal.aborted) { Promise.resolve(created.close()).catch(() => {}); }
            else context = created;
            return created;
          });
          await abortable(pendingContext, signal);
        }
        if (options.cookieJar) {
          try {
            if (!context || typeof context.setCookie !== 'function') throw new Error();
            await abortable(context.setCookie(...options.cookieJar.browserCookies()), signal);
          } catch {
            // Protocol errors may serialize the credentials passed to Chromium.
            throw new FetcharyBrowserError(`could not import ${options.session ? 'saved session' : options.cookiesFromBrowser ? 'browser cookies' : 'cookieFile'} into the browser context`, {url:options.url, phase:'cookies'});
          }
        }
        const pendingPage = Promise.resolve((context || browser).newPage()).then(created => {
          if (signal.aborted) { Promise.resolve(created.close()).catch(() => {}); }
          else page = created;
          return created;
        });
        await abortable(pendingPage, signal);
        await applyBrowserProfile(page, options, signal);
        if (native) {
          const failNativeResource = error => {
            requestError ||= browserError('native browser resource failed', options, error, 'resource');
            controller.abort(requestError);
          };
          nativeTargets = await guardNativeTargets(page, { ...options, signal }, failNativeResource);
          nativeResponses = await observeNativeResponses(page, { ...options, signal }, error => {
            failNativeResource(error);
          });
        } else if (!options.passiveTrackerCapture) requestBodies = await browserRequestBodies(page, signal);
        if (typeof page.setRequestInterception === 'function') {
          await page.setRequestInterception(true);
          if (native && linkedInOperation) {
            page.on('response', response => {
              const request = response.request();
              const lease = leases.get(request);
              if (!lease) return;
              observedNativeResponses.add(response);
              const error = linkedInOperation.response({ url: response.url(), status: response.status(), headers: response.headers(), document: false });
              if (error) { lease.failed = true; requestError ||= error; controller.abort(error); }
            });
            const finish = request => { const lease = leases.get(request); if (lease) { leases.delete(request); releaseLease(lease); } };
            page.on('requestfinished', finish);
            page.on('requestfailed', request => { const lease = leases.get(request); if (lease) lease.failed = true; finish(request); });
          }
          page.on('request', request => {
            const task = (async () => {
              try {
                if (options.passiveTrackerCapture) {
                  // Render only the captured document. No scripts, pixels,
                  // beacons, child navigations or other resources reach HTTP.
                  if (suppliedDocument || !request.isNavigationRequest() || request.url() !== options.url) return await request.abort();
                  suppliedDocument = true;
                  return await request.respond({ status: options.documentSnapshot.status, body: options.documentSnapshot.rawBody,
                    headers: { 'content-type': options.documentSnapshot.contentType || 'text/html',
                      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'" } });
                }
                if (options.linkedInHttpSnapshot && !suppliedDocument && request.isNavigationRequest() && request.url() === options.url) {
                  suppliedDocument = true;
                  const snapshot = options.linkedInHttpSnapshot;
                  return await request.respond({ status: snapshot.status, body: snapshot.rawBody,
                    headers: snapshot.replayHeaders || { 'content-type': snapshot.contentType || 'text/html' } });
                }
                if (!/^https?:/.test(request.url())) {
                  if (request.isNavigationRequest()) throw new Error('unsupported navigation scheme');
                  nativeResponses?.ignore(request.id);
                  return await request.abort();
                }
                if (isOptionalMetaTelemetry(request, options.url) || isOptionalLinkedInTelemetry(request)
                  || !request.isNavigationRequest() && (options.blockedResourceTypes || []).includes(request.resourceType?.())) {
                  nativeResponses?.ignore(request.id);
                  return await request.abort();
                }
                if (native) {
                  if (new URL(request.url()).protocol !== 'https:') throw new Error('native browser transport requires HTTPS');
                  if ((request.redirectChain?.().length || 0) > 10) throw new Error('too many redirects');
                  await validateRemoteUrl(request.url(), { ...options, signal });
                }
                const originalHeaders = new Headers(request.headers());
                const headersForRequest = new Headers(originalHeaders);
                // Profile language defaults also belong on cross-origin
                // subresources. Explicit caller headers remain origin-scoped.
                if (options.resolvedProfile && !(options.scopedHeaderNames || []).includes('accept-language')) {
                  const language = new Headers(options.headers).get('accept-language');
                  if (language) headersForRequest.set('accept-language', language);
                }
                if (new URL(request.url()).origin === (options.headerOrigin || new URL(options.url).origin)) {
                  for (const [name, value] of new Headers(options.headers)) headersForRequest.set(name, value);
                } else if (native) {
                  for (const name of options.scopedHeaderNames || []) headersForRequest.delete(name);
                }
                if (native) {
                  // Preserve Chromium's native header/cookie handling whenever
                  // origin-scoped caller settings require no actual override.
                  const unchanged = JSON.stringify([...headersForRequest]) === JSON.stringify([...originalHeaders]);
                  if (linkedInOperation && isLinkedInUrl(request.url())) leases.set(request, await linkedInOperation.acquire(signal));
                  return await request.continue(unchanged ? undefined : { headers: Object.fromEntries(headersForRequest) });
                }
                const resource = await readResource(request.url(), { ...options, signal, followRedirects: false,
                  linkedInDocument: request.isNavigationRequest(),
                  cookieHeaderFromBrowser: true, headers: Object.fromEntries(headersForRequest), method: request.method(), body: await requestBodies.read(request) }, options.maxResponseBytes);
                if (linkedInOperation && request.isNavigationRequest()
                  && (typeof page.mainFrame !== 'function' || request.frame() === page.mainFrame())) {
                  guardedDocument = { status: resource.status, contentType: resource.contentType, rawBody: resource.body,
                    rawHtml: decodeBody(resource.body, resource.contentType), rawFinalUrl: resource.url,
                    rawCapturedAt: new Date().toISOString(), etag: resource.headers.get('etag'), lastModified: resource.headers.get('last-modified') };
                }
                transferred += resource.body.length;
                if (transferred > options.maxResponseBytes * 4) {
                  const error = new Error('browser resource budget exceeded');
                  controller.abort(error);
                  throw error;
                }
                if (['xhr', 'fetch'].includes(request.resourceType?.())) {
                  postCollector.add(request.url(), resource.status, resource.contentType, resource.body);
                }
                const headers = Object.fromEntries(resource.headers);
                // Set-Cookie is not comma-joinable (Expires itself contains a
                // comma). Keep each header so Chromium stores every cookie.
                const setCookies = resource.headers.getSetCookie();
                if (setCookies.length) headers['set-cookie'] = setCookies;
                delete headers['content-encoding']; delete headers['content-length']; delete headers['transfer-encoding'];
                await request.respond({ status: resource.status, headers, body: resource.body });
              } catch (error) {
                requestError ||= error;
                await request.abort().catch(() => {});
                if (native || error.linkedin) controller.abort(browserError('browser resource failed', options, error, 'resource'));
              }
            })();
            activeRequests.add(task);
            task.finally(() => activeRequests.delete(task)).catch(() => {});
          });
        } else if (native || options.passiveTrackerCapture || !options.allowPrivateNetwork) throw new Error('browser implementation must support guarded request interception');
        await prepareVendorPage(page, options.url, vendors);
        navigation = await abortable(page.goto(options.url, { waitUntil: 'load', timeout: linkedInOperation
          ? Math.max(1, linkedInOperation.deadline - Date.now()) : options.timeout }), signal);
        navigationCapturedAt = new Date().toISOString();
        if (native && linkedInOperation && navigation && !observedNativeResponses.has(navigation)) {
          const error = linkedInOperation.response({ url: navigation.url(), status: navigation.status(), headers: navigation.headers(), document: false });
          if (error) throw error;
        }
        if (navigation && navigation.status() >= 400) {
          const error = new Error(`HTTP ${navigation.status()}`);
          error.status = navigation.status();
          throw error;
        }
      } catch (cause) {
        throw browserError(`browser navigation failed for ${options.url}`, options, cause, 'navigation');
      }

      checkRequestErrors();
      let postLoad;
      try {
        postLoad = await abortable(waitAfterLoad(page, { ...options, signal }, vendors), signal);
      } catch (cause) {
        throw browserError(`post-load wait failed for ${options.url}`, options, cause, 'post-load-wait');
      }

      let renderedHtml;
      let browserFinalUrl;
      let priceVisibility;
      try {
        signal.throwIfAborted();
        checkRequestErrors();
        if (!options.passiveTrackerCapture) priceVisibility = await abortable(require('../extract/price/visibility').capturePriceVisibility(page).catch(() => undefined), signal);
        renderedHtml = await abortable(page.content(), signal);
        if (Buffer.byteLength(renderedHtml) > options.maxResponseBytes) throw new Error('rendered HTML exceeds maxResponseBytes');
        if (typeof renderedHtml !== 'string' || !renderedHtml.trim()) throw new Error('invalid rendered HTML snapshot');
        browserFinalUrl = typeof page.url === 'function' ? page.url() : options.url;
        await validateRemoteUrl(browserFinalUrl, options);
        await nativeResponses?.flush();
        checkRequestErrors();
      } catch (cause) {
        throw browserError(`could not snapshot rendered DOM for ${options.url}`, options, cause, 'snapshot');
      }
      let nativeDocument;
      if (native) {
        try {
          if (!navigation || typeof navigation.buffer !== 'function') throw new Error('could not read native browser document');
          const body = Buffer.from(await abortable(navigation.buffer(), signal));
          if (body.length > options.maxResponseBytes) throw browserError('native browser resource failed', options, new Error('response exceeds maxResponseBytes'), 'resource');
          const contentType = navigation.headers()['content-type'] || null;
          const rawFinalUrl = navigation.url();
          await validateRemoteUrl(rawFinalUrl, { ...options, signal });
          nativeDocument = { status: navigation.status(), contentType, rawBody: body, rawHtml: decodeBody(body, contentType),
            rawFinalUrl, rawCapturedAt: navigationCapturedAt, etag: null, lastModified: null };
        } catch (error) { throw browserError('could not read native browser document', options, error, 'snapshot'); }
      }
      await nativeResponses?.flush();
      checkRequestErrors();
      return {
        ...(linkedInOperation && !native && !guardedDocument && !options.linkedInHttpSnapshot ? {
          rawBody: Buffer.from(renderedHtml), rawHtml: renderedHtml, rawFinalUrl: browserFinalUrl,
          rawCapturedAt: navigationCapturedAt, status: navigation?.status?.() ?? 200, contentType: 'text/html', etag: null, lastModified: null,
        } : {}),
        ...(!options.linkedInHttpSnapshot ? guardedDocument : undefined),
        ...nativeDocument,
        renderedHtml: nativeDocument?.contentType && !/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(nativeDocument.contentType) ? null : renderedHtml,
        browserFinalUrl,
        renderedCapturedAt: new Date().toISOString(),
        ...(priceVisibility ? { priceVisibility } : {}),
        ...(options.capturePostResponses ? { postResponses: nativeResponses?.postResponses || postCollector.postResponses } : {}),
        ...postLoad,
        cacheable: navigation?.status?.() !== 206 && !navigation?.headers?.()['set-cookie']
          && !/\b(?:private|no-store|no-cache)\b/i.test(navigation?.headers?.()['cache-control'] || '')
          && (!postLoad.consent.detected || postLoad.consent.status === 'handled'),
      };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      controller.abort();
      if (page) {
        try { await page.close(); } catch {}
      }
      if (context) {
        try { await context.close(); } catch {}
      }
      await Promise.allSettled([...activeRequests]);
      for (const lease of leases.values()) { lease.failed = true; releaseLease(lease); }
      leases.clear();
      await Promise.allSettled([...releasingLeases]);
      await requestBodies?.close();
      await nativeResponses?.close();
      await nativeTargets?.close();
      if (browser && (native || typeof browser.createBrowserContext !== 'function')) {
        for (const record of this.browserRecords) {
          if (record.browser !== browser) continue;
          this.browserRecords.delete(record);
          record.closed = true;
          try { await browser.close(); } catch {}
          finally { record.controller.abort(); }
        }
      }
      await nativeProxy?.close();
    }
  }

  async close() {
    this.browserPool.clear();
    const records = [...this.browserRecords];
    this.browserRecords.clear();
    for (const record of records) {
      if (record.closed) continue;
      record.closed = true;
      if (record.browser) {
        try { await record.browser.close(); } catch {}
        finally { record.controller.abort(); }
      } else {
        record.controller.abort();
        // A custom launcher may ignore cancellation. Close a late result without
        // making the already aborted capture wait for an unresolved launcher.
        record.promise.then(late => late.close()).catch(() => {});
      }
    }
  }
}

module.exports = { BrowserCapture };
