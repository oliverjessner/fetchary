'use strict';

const { validateRemoteUrl } = require('../utils/url');
const { readResource, abortable } = require('./http');
const { FetcharyBrowserError } = require('../errors');
const { browserInstallHint } = require('./browser-install');
const { launchBrowser } = require('./browser-runtime');
const { browserRequestBodies } = require('./browser-request-body');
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
    const key = JSON.stringify([options.browserLanguage || null, options.insecure !== false]);
    let record = this.browserPool.get(key);
    if (!record) {
      record = { browser: null, claimed: false, closed: false };
      this.browserRecords.add(record);
      this.browserPool.set(key, record);
      record.promise = Promise.resolve()
        .then(() => this.launch({ headless: true, acceptInsecureCerts: options.insecure !== false, timeout: options.timeout, signal: options.signal, args: ['--disable-background-networking', '--disable-quic', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', ...(options.browserLanguage ? [`--lang=${options.browserLanguage}`] : [])] }))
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
    const vendors = options.passiveTrackerCapture ? [] : this.getVendors();
    await validateRemoteUrl(options.url, options);
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(new Error('browser capture timed out')), options.timeout + options.waitAfterLoadMs);
    const abort = () => { page?.close().catch(() => {}); };
    signal.addEventListener('abort', abort, { once: true });
    let requestError;
    let transferred = 0;
    const activeRequests = new Set();
    let page;
    let requestBodies;
    let context;
    let browser;
    let navigation;
    let suppliedDocument = false;
    const checkRequestErrors = () => {
      if (requestError) throw browserError(`browser resource request failed for ${options.url}`, options, requestError, 'resource');
    };
    try {
      signal.throwIfAborted();
      browser = await abortable(this._getBrowser(options), signal).catch(cause => {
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
        if (!options.passiveTrackerCapture) requestBodies = await browserRequestBodies(page, signal);
        if (typeof page.setRequestInterception === 'function') {
          await page.setRequestInterception(true);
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
                if (!/^https?:/.test(request.url())) {
                  if (request.isNavigationRequest()) throw new Error('unsupported navigation scheme');
                  return await request.abort();
                }
                if (isOptionalMetaTelemetry(request, options.url)) return await request.abort();
                if (!request.isNavigationRequest() && (options.blockedResourceTypes || []).includes(request.resourceType?.())) return await request.abort();
                const headersForRequest = new Headers(request.headers());
                // Profile language defaults also belong on cross-origin
                // subresources. Explicit caller headers remain origin-scoped.
                if (options.resolvedProfile && !(options.scopedHeaderNames || []).includes('accept-language')) {
                  const language = new Headers(options.headers).get('accept-language');
                  if (language) headersForRequest.set('accept-language', language);
                }
                if (new URL(request.url()).origin === new URL(options.url).origin) {
                  for (const [name, value] of new Headers(options.headers)) headersForRequest.set(name, value);
                }
                const resource = await readResource(request.url(), { ...options, signal, followRedirects: false,
                  cookieHeaderFromBrowser: true, headers: Object.fromEntries(headersForRequest), method: request.method(), body: await requestBodies.read(request) }, options.maxResponseBytes);
                transferred += resource.body.length;
                if (transferred > options.maxResponseBytes * 4) {
                  const error = new Error('browser resource budget exceeded');
                  controller.abort(error);
                  throw error;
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
              }
            })();
            activeRequests.add(task);
            task.finally(() => activeRequests.delete(task)).catch(() => {});
          });
        } else if (options.passiveTrackerCapture || !options.allowPrivateNetwork) throw new Error('browser implementation must support guarded request interception');
        await prepareVendorPage(page, options.url, vendors);
        navigation = await abortable(page.goto(options.url, { waitUntil: 'load', timeout: options.timeout }), signal);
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
      } catch (cause) {
        throw browserError(`could not snapshot rendered DOM for ${options.url}`, options, cause, 'snapshot');
      }
      return {
        renderedHtml,
        browserFinalUrl,
        renderedCapturedAt: new Date().toISOString(),
        ...(priceVisibility ? { priceVisibility } : {}),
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
      await requestBodies?.close();
      if (browser && typeof browser.createBrowserContext !== 'function') {
        for (const record of this.browserRecords) {
          if (record.browser !== browser) continue;
          this.browserRecords.delete(record);
          record.closed = true;
          try { await browser.close(); } catch {}
        }
      }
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
      } else {
        // A custom launcher may ignore cancellation. Close a late result without
        // making the already aborted capture wait for an unresolved launcher.
        record.promise.then(late => late.close()).catch(() => {});
      }
    }
  }
}

module.exports = { BrowserCapture };
