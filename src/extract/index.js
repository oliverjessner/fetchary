'use strict';

const { parseHTML } = require('linkedom');
const { isAbsolute } = require('node:path');
const { CaptureManager, shouldRender, sharedCaptureCache } = require('../capture');
const { createCaptureSession } = require('../capture/session');
const { loadCookieJar } = require('../capture/cookies');
const { sanitizeCookieError } = require('../capture/cookie-errors');
const { loadBrowserCookieJar } = require('../capture/browser-cookies');
const { loadSessionJar, validateSessionName, sessionDirectory } = require('../auth/sessions');
const { createCaptureCache, validateCacheTtl } = require('../capture/cache');
const { validateUrl } = require('../utils/url');
const { parseWaitAfterLoad, validateSelectors } = require('../utils/options');
const { selectHtml, selectText, htmlToText } = require('../utils/html');
const { classifyUrl, sameEntity, domains } = require('../utils/social');
const { discoverVendors } = require('../vendors');
const { FetcharyValidationError, FetcharyNotFoundError, FetcharyFetchError, FetcharyBrowserError } = require('../errors');
const { httpUrl, documentBase, readResource, selectImage } = require('./images');
const { imageLinks } = require('./image-links');
const { stylesheetImages } = require('./stylesheet-images');
const { domainRules, optionsForDomain, mergeOptions } = require('../utils/domain-options');
const { validateProfileOptions, createProfileManager, sharedProfileManager, profileManagerOption,
  applyProfileOptions, profileMetadata } = require('../profiles');
const { socialLinks } = require('./social-links');
const { insightBuilder, isVisible } = require('../metrics/insights');
const contacts = require('./contacts');
const { pageLinks, sitemapLinks } = require('./links');
const { documentLinks } = require('./documents');
const { videoLinks } = require('./videos');
const { postsCaptureUrl } = require('./posts/common');
const { postLinks } = require('./posts');
const { pageMetadata: extractPageMetadata } = require('./metadata');
const { structuredData } = require('./structured-data');
const { trackerIntelligence } = require('./tracker-intelligence');
const { extractPrices, normalizePriceContext } = require('./price');
const { consentMetadata } = require('../capture/consent-wall');
const { createJobRegistry } = require('../jobs');
const { snapshot } = require('../jobs/snapshot');
const { ensureLinkedInOperation, operationKey, waitKey, linkedInError } = require('../capture/linkedin');
const { isLinkedInUrl, issue: linkedInIssue } = require('../capture/linkedin-response');

const clientCache = Symbol('captureCache');
const analysisSession = Symbol('analysisSession');
const sessionCookies = Symbol('sessionCookies');
const resolvedRequestProfile = Symbol('resolvedRequestProfile');
const types = ['text','html','favicon','images','videos','posts','avatar','selector','social-links','social-insights','emails','telephone','links','documents','metadata','structured-data','tracker-intelligence','price'];

function validateOptionsObject(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new FetcharyValidationError('options must be an object');
}

function extractionOptions(options = {}) {
  validateOptionsObject(options);
  const profiles = validateProfileOptions(options);
  for (const name of ['method','body','followRedirects','getVendors']) if (Object.hasOwn(options, name)) throw new FetcharyValidationError(`${name} is not an extraction option`);
  const settings = {
    fetch: options.fetch, launchBrowser: options.launchBrowser, headers: options.headers, signal: options.signal, cookieFile: options.cookieFile,
    cookiesFromBrowser:options.cookiesFromBrowser, browserProfile:options.browserProfile, session:options.session, sessionDir:options.sessionDir,
    lookup: options.lookup, allowPrivateNetwork: options.allowPrivateNetwork, insecure: options.insecure ?? true,
    timeout: options.timeout ?? 30_000, userAgent: options.userAgent ?? 'fetchary/2.0',
    browserUserAgent: options.userAgent ?? 'fetchary/2.0', mode: options.mode ?? 'auto',
    browserTransport: options.browserTransport ?? 'guarded',
    consent: options.consent === undefined ? 'reject' : options.consent,
    waitAfterLoadMs: parseWaitAfterLoad(options.waitAfterLoad), maxResponseBytes: options.maxResponseBytes ?? 45 * 1024 * 1024,
    cacheTtlMs: validateCacheTtl(options.cacheTtlMs), captureCache: options[clientCache],
    blockedResourceTypes: options.blockedResourceTypes === undefined ? [] : options.blockedResourceTypes,
    linkedinOperation: options[operationKey], [waitKey]: options[waitKey],
  };
  if (!['auto','http','browser'].includes(settings.mode)) throw new FetcharyValidationError('mode must be auto, http or browser');
  if (!['guarded','native'].includes(settings.browserTransport)) throw new FetcharyValidationError('browserTransport must be guarded or native');
  if (!['reject','accept','off'].includes(settings.consent)) throw new FetcharyValidationError('consent must be reject, accept or off');
  for (const name of ['fetch','launchBrowser','lookup']) if (settings[name] !== undefined && typeof settings[name] !== 'function') throw new FetcharyValidationError(`${name} must be a function`);
  if (!Number.isFinite(settings.timeout) || settings.timeout <= 0) throw new FetcharyValidationError('timeout must be greater than zero');
  if (!Number.isSafeInteger(settings.maxResponseBytes) || settings.maxResponseBytes < 1) throw new FetcharyValidationError('maxResponseBytes must be a positive safe integer');
  if (typeof settings.userAgent !== 'string' || !settings.userAgent.trim()) throw new FetcharyValidationError('userAgent must be a non-empty string');
  for (const name of ['allowPrivateNetwork','insecure','unique','includeMetadata','includeStylesheets','all','binary','details','deobfuscate']) if (options[name] !== undefined && typeof options[name] !== 'boolean') throw new FetcharyValidationError(`${name} must be a boolean`);
  if (!Array.isArray(settings.blockedResourceTypes) || settings.blockedResourceTypes.some(type => !['image','font','media','stylesheet','script','xhr','fetch','eventsource','websocket','manifest','other'].includes(type))) throw new FetcharyValidationError('blockedResourceTypes must contain supported browser subresource types');
  settings.blockedResourceTypes = [...new Set(settings.blockedResourceTypes)].sort();
  if (settings.signal !== undefined && !(settings.signal instanceof AbortSignal)) throw new FetcharyValidationError('signal must be an AbortSignal');
  if (settings.cookieFile !== undefined && (typeof settings.cookieFile !== 'string' || !settings.cookieFile.trim() || settings.cookieFile.length > 4096)) throw new FetcharyValidationError('cookieFile must be a non-empty file path');
  if (settings.cookiesFromBrowser !== undefined && settings.cookiesFromBrowser !== 'chrome') throw new FetcharyValidationError('cookiesFromBrowser must be chrome');
  if (settings.cookieFile && settings.cookiesFromBrowser) throw new FetcharyValidationError('cookieFile and cookiesFromBrowser cannot be combined');
  if (settings.session !== undefined) validateSessionName(settings.session);
  if (settings.sessionDir !== undefined) {
    sessionDirectory(settings);
    if (!settings.session) throw new FetcharyValidationError('sessionDir requires session');
  }
  if (settings.session && (settings.cookieFile || settings.cookiesFromBrowser)) throw new FetcharyValidationError('session cannot be combined with cookieFile or cookiesFromBrowser');
  if (settings.browserProfile !== undefined) {
    const profile = settings.browserProfile;
    if (typeof profile !== 'string' || !profile.trim() || profile.length > 4096 || /[\x00-\x1f\x7f]/.test(profile)
      || !isAbsolute(profile) && (profile === '.' || profile === '..' || /[/\\]/.test(profile))) throw new FetcharyValidationError('browserProfile must be a profile directory name or an absolute directory path');
    if (!settings.cookiesFromBrowser) throw new FetcharyValidationError('browserProfile requires cookiesFromBrowser');
  }
  try { if (settings.headers !== undefined) settings.headers = Object.fromEntries(new Headers(settings.headers)); } catch (cause) { throw new FetcharyValidationError('invalid request headers', { cause }); }
  try { settings.browserLanguage = Intl.getCanonicalLocales(new Headers(settings.headers).get('accept-language')?.split(',')[0].split(';')[0].trim() || [])[0]; } catch {}
  if ((settings.cookieFile || settings.cookiesFromBrowser || settings.session) && new Headers(settings.headers).has('cookie')) throw new FetcharyValidationError('session cookies cannot be combined with a Cookie header');
  return Object.assign(settings, profiles);
}

async function operationSettings(url, options) {
  const settings = extractionOptions(options);
  try {
    settings.signal?.throwIfAborted();
    const target = new URL(url);
    const stableLinkedIn = isLinkedInUrl(url) && ['profile', 'profiles', 'profileRotation'].every(key => options[key] === undefined);
    const resolution = options[resolvedRequestProfile] || await (options[profileManagerOption] || sharedProfileManager)
      .resolve({ ...options, ...(stableLinkedIn ? { profileRotation: 'off' } : {}), authenticated: Boolean(target.username || target.password) });
    settings[resolvedRequestProfile] = resolution;
    return applyProfileOptions(settings, resolution, options);
  } catch (error) {
    if (settings.signal?.aborted) {
      error = new FetcharyFetchError('extraction aborted', { url, cause: settings.signal.reason });
      if (settings.cookieFile || settings.cookiesFromBrowser || settings.session) error = sanitizeCookieError(error);
    }
    throw error;
  }
}

async function loadSessionCookies(settings, url) {
  try {
    if (settings.session) return await loadSessionJar(settings.session, url, settings);
    return await (settings.cookiesFromBrowser ? loadBrowserCookieJar(settings, url) : loadCookieJar(settings.cookieFile, url, settings.signal));
  } catch (error) {
    if (error instanceof FetcharyFetchError) throw sanitizeCookieError(error);
    // Import validation errors already contain safe, actionable guidance.
    throw error;
  }
}

function scopedHeaders(settings, options) {
  const explicit = new Headers(options.headers);
  return Object.keys(settings.headers || {}).filter(name => name !== 'user-agent'
    && (name !== 'accept-language' || explicit.has(name)));
}

function pageMetadata(page) {
  return { requestedUrl: page.requestedUrl, finalUrl: page.browserFinalUrl || page.rawFinalUrl, rawFinalUrl: page.rawFinalUrl,
    capturedAt: page.renderedCapturedAt || page.rawCapturedAt, extractedAt: new Date().toISOString(), status: page.status,
    contentType: page.contentType, captureMode: page.captureMode, dismissedOverlays: [...page.dismissedOverlays],
    consent: { ...page.consent }, cache: { ...page.cache },
    ...(page.profile ? { profile: structuredClone(page.profile) } : {}) };
}
function pageHtml(page) { return page.renderedHtml ?? page.rawHtml ?? page.rawBody.toString('utf8'); }
function pageDocument(page) { return parseHTML(pageHtml(page)).document; }

function accessStatus(page, visibleOnly = false) {
  if (page.accessIssue) return page.accessIssue.state === 'login_required' ? 'login_required' : 'blocked';
  const document = pageDocument(page);
  const present = selector => [...document.querySelectorAll(selector)].some(element => !visibleOnly || isVisible(element));
  const title = document.querySelector('title')?.textContent || '';
  if (/captcha|just a moment|access denied|verify.*human|attention required/i.test(title)
    || present('[id^="cf-chl-"], #challenge-form, .g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*="captcha"]')) return 'blocked';
  const pathname = new URL(pageMetadata(page).finalUrl).pathname;
  if (/\/(?:login|signin|authwall|checkpoint|accounts\/login)(?:\/|$)/i.test(pathname)
    || /^(?:sign in|log in|login required|sign up)/i.test(title) || present('input[type="password"]')) return 'login_required';
  return null;
}

function fallbackNeeded(page, result, type, settings) {
  if (type === 'tracker-intelligence') return false;
  if (!shouldRender(page.contentType) || accessStatus(page, type === 'posts')) return false;
  if (page.consent?.detected && settings.consent !== 'off') return true;
  const html = pageHtml(page);
  const scripts = /<script\b/i.test(html);
  if (type === 'price') return result.data.status === 'unavailable' && /price|preis|product|__next|id=["'](?:root|app)["']/i.test(html) && [...pageDocument(page).querySelectorAll('script')]
    .some(script => /^(?:|module|(?:text|application)\/(?:java|ecma)script)$/.test((script.getAttribute('type') || '').trim().toLowerCase()));
  if (type === 'metadata' || type === 'structured-data') {
    const executable = [...pageDocument(page).querySelectorAll('script')].some(script => /^(?:|module|(?:text|application)\/(?:java|ecma)script)$/.test((script.getAttribute('type') || '').trim().toLowerCase()));
    return executable && (type === 'metadata' ? !['title','description','canonical','language','publishedAt','modifiedAt'].some(key => result.data[key]) && !result.data.authors?.length && !result.data.publisher && !result.data.scientific?.doi : !result.data.jsonLd.length && !result.data.microdata.length);
  }
  if (type === 'social-insights') return ['unavailable','partial'].includes(result.data.status) && scripts;
  if (type === 'selector') return !result.data.matched && scripts;
  if (['images','videos','posts','social-links','emails','telephone','links','documents'].includes(type)) return result.data.length === 0 && scripts;
  const document = pageDocument(page);
  const text = htmlToText((document.body || document).toString());
  return scripts && (!text || /id=["'](?:root|app|__next)["']/i.test(html) && text.length < 40);
}

function linkedInExtractionState(page, result, type) {
  if (page.accessIssue) return page.accessIssue.state;
  const data = result.data;
  if (type === 'social-insights') return data.status === 'available' ? 'extracted' : data.status === 'partial' ? 'partial' : 'extraction_failed';
  let valid;
  if (type === 'selector') valid = data.matched;
  else if (type === 'metadata') valid = ['title', 'description', 'canonical', 'language', 'publishedAt', 'modifiedAt'].some(key => data[key]) || data.authors?.length;
  else if (type === 'structured-data') valid = data.jsonLd.length || data.microdata.length;
  else if (Array.isArray(data)) valid = data.length;
  else valid = typeof data === 'string' ? data.trim() : data;
  return valid ? 'extracted' : 'extraction_failed';
}

async function withCapture(url, options, type, operation) {
  const requestedUrl = validateUrl(url);
  const settings = await operationSettings(requestedUrl, options);
  if (settings.cookieFile || settings.cookiesFromBrowser || settings.session) settings.cookieJar = options[sessionCookies] || await loadSessionCookies(settings, requestedUrl);
  settings.passiveTrackerCapture = type === 'tracker-intelligence';
  settings.capturePostResponses = type === 'posts';
  settings.headerOrigin = new URL(requestedUrl).origin;
  settings.scopedHeaderNames = scopedHeaders(settings, options);
  const linkedInOperation = ensureLinkedInOperation(settings, requestedUrl);
  const session = options[analysisSession];
  const capture = session || new CaptureManager(settings);
  settings.observeResource = event => capture.recordResource(event);
  let page;
  try {
    const source = { url: requestedUrl, captureMode: settings.mode === 'browser' ? 'browser' : 'http', waitAfterLoadMs: settings.waitAfterLoadMs };
    if (type === 'posts') {
      const transportUrl = postsCaptureUrl(requestedUrl);
      if (transportUrl !== requestedUrl) source.transportUrl = transportUrl;
    }
    page = await capture.capture(source);
    if (page.accessIssue && !['posts', 'social-insights'].includes(type)) throw linkedInError(page.accessIssue, linkedInOperation);
    let result;
    try { result = await operation(page, settings); } catch (error) {
      if (!(error instanceof FetcharyNotFoundError) || settings.mode !== 'auto' || !shouldRender(page.contentType) || accessStatus(page)) throw error;
    }
    if (settings.mode === 'auto' && (!result || fallbackNeeded(page, result, type, settings))) {
      linkedInOperation?.fallback();
      capture.noteFallback(page.consent?.detected ? 'consent_wall' : !result ? 'not_found' : type === 'social-insights' ? 'incomplete_social_insights' : `missing_${type}_content`);
      let rendered;
      try { rendered = await capture.capture({ ...source, captureMode: 'browser', httpCapture: page }); }
      catch (error) {
        // Optional rendering must not discard public metrics already read from
        // HTTP. Explicit browser captures and entirely unavailable results fail.
        if (type !== 'social-insights' || result?.data.status !== 'partial' || !(error instanceof FetcharyBrowserError) || error.linkedin || [401,403,429].includes(error.status)) throw error;
      }
      if (rendered) {
        page = rendered;
        if (page.accessIssue && !['posts', 'social-insights'].includes(type)) throw linkedInError(page.accessIssue, linkedInOperation);
        result = await operation(page, settings);
      }
    }
    settings.signal?.throwIfAborted();
    let linkedin;
    if (linkedInOperation) {
      const state = linkedInExtractionState(page, result, type);
      linkedin = { ...page.accessIssue, state, final: true, ...linkedInOperation.diagnostics() };
      if (state === 'extraction_failed') linkedin.nextAction = 'inspect_response';
      linkedInOperation.extraction(state, page.cache.hit);
    }
    return { ...pageMetadata(page), type, ...result, ...(linkedin ? { linkedin } : {}) };
  } catch (error) {
    linkedInOperation?.extraction('extraction_failed');
    if (linkedInOperation && !error.linkedin && [FetcharyFetchError, FetcharyBrowserError, FetcharyNotFoundError].some(Type => error instanceof Type)) {
      const network = error.cause?.message === 'native browser resource request failed';
      error.linkedin = linkedInOperation.access(linkedInIssue(error instanceof FetcharyNotFoundError ? 'extraction_failed'
        : network ? 'network_error' : 'unknown_response', error.status)).linkedin;
      await linkedInOperation.persistence;
    }
    if (settings.signal?.aborted) {
      error = new FetcharyFetchError('extraction aborted', { url: requestedUrl, cause: settings.signal.reason });
      if (!settings.cookieJar) throw error;
    }
    if (settings.cookieJar || linkedInOperation && ['authorization', 'cookie', 'proxy-authorization'].some(name => new Headers(settings.headers).has(name))) error = sanitizeCookieError(error);
    if (error instanceof FetcharyFetchError || error instanceof FetcharyBrowserError) {
      error.profile = profileMetadata(settings, error instanceof FetcharyBrowserError ? 'browser' : 'http');
    }
    throw error;
  } finally { if (!session) await capture.close(); }
}

async function analyse(url, options = {}) {
  const started = performance.now();
  const requestedUrl = validateUrl(url);
  let settings = extractionOptions(options);
  await contacts.validateDefaultCountry(options.defaultCountry);
  if (options.binary) throw new FetcharyValidationError('binary is not supported for analyse');
  for (const name of ['selector','all','attribute','format','platform','unique','includeMetadata','sources','includeStylesheets','includeSelectors','ignoreSelectors','productSelector','priceSelector','country','language','details','deobfuscate']) {
    if (Object.hasOwn(options, name)) throw new FetcharyValidationError(`${name} is not supported for analyse`);
  }
  settings = await operationSettings(requestedUrl, options);
  if (settings.cookieFile || settings.cookiesFromBrowser || settings.session) settings.cookieJar = await loadSessionCookies(settings, requestedUrl);
  settings.headerOrigin = new URL(requestedUrl).origin;
  settings.scopedHeaderNames = scopedHeaders(settings, options);
  ensureLinkedInOperation(settings, requestedUrl);
  const session = createCaptureSession(requestedUrl, settings);
  const methods = { favicon: extractFavicon, links: extractLinks, 'social-links': extractSocialLinks,
    emails: extractEmails, telephone: extractTelephone, images: extractImages, documents: extractDocuments,
    'structured-data': extractStructuredData, metadata: extractMetadata, 'tracker-intelligence': extractTrackerIntelligence, price: extractPrice };
  try {
    // Fail once for a failed primary capture; retain section-specific failures.
    await session.capture({ captureMode: settings.mode === 'browser' ? 'browser' : 'http' });
    const entries = Object.entries(methods);
    const sections = {};
    const settled = await Promise.allSettled(entries.map(async ([type, method]) => {
      const sectionStarted = performance.now();
      try { return await method(requestedUrl, { ...options, binary: false, [analysisSession]: session,
        [resolvedRequestProfile]: settings[resolvedRequestProfile], [sessionCookies]: settings.cookieJar, [operationKey]: settings.linkedinOperation }); }
      finally { sections[type] = performance.now() - sectionStarted; }
    }));
    if (settings.signal?.aborted) throw new FetcharyFetchError('analysis aborted', { url: requestedUrl, cause: settings.signal.reason });
    const results = {}; const errors = {};
    for (let index = 0; index < entries.length; index++) {
      const [type] = entries[index]; const outcome = settled[index];
      results[type] = outcome.status === 'fulfilled' ? outcome.value : null;
      if (outcome.status === 'rejected') {
        const error = outcome.reason;
        errors[type] = { error: error.name || 'Error', message: error.message || String(error),
          ...(error.status === undefined ? {} : { status: error.status }), ...(error.phase === undefined ? {} : { phase: error.phase }) };
      }
    }
    const failed = Object.keys(errors).length;
    return { ...pageMetadata(session.page), type: 'analyse', results, errors, summary: { succeeded: entries.length - failed, failed },
      diagnostics: { ...session.getDiagnostics(), durationMs: performance.now() - started, sectionMs: sections } };
  } catch (error) {
    if (settings.signal?.aborted) error = new FetcharyFetchError('analysis aborted', { url: requestedUrl, cause: settings.signal.reason });
    if (settings.cookieJar) error = sanitizeCookieError(error);
    if (settings.cookieJar && (error instanceof FetcharyFetchError || error instanceof FetcharyBrowserError)) {
      error.profile = profileMetadata(settings, error instanceof FetcharyBrowserError ? 'browser' : 'http');
    }
    throw error;
  } finally { await session.close(); }
}

function textOrHtml(url, options, type) {
  extractionOptions(options);
  const includeSelectors = validateSelectors(options.includeSelectors ?? [], 'include');
  const ignoreSelectors = validateSelectors(options.ignoreSelectors ?? [], 'ignore');
  return withCapture(url, options, type, page => {
    const html = pageHtml(page);
    const content = shouldRender(page.contentType) ? (type === 'text' ? selectText : selectHtml)(html, { includeSelectors, ignoreSelectors }) : html;
    return { data: content, content, format: type };
  });
}
async function extractText(url, options = {}) { return textOrHtml(url, options, 'text'); }
async function extractHtml(url, options = {}) { return textOrHtml(url, options, 'html'); }

async function extractMetadata(url, options = {}) {
  return withCapture(url, options, 'metadata', (page, settings) => {
    const data = extractPageMetadata(shouldRender(page.contentType) ? pageDocument(page) : null, pageMetadata(page).finalUrl, settings.maxResponseBytes);
    return { data, metadata: data };
  });
}
async function extractStructuredData(url, options = {}) {
  return withCapture(url, options, 'structured-data', (page, settings) => {
    const jsonLd = page.contentType?.split(';')[0].trim().toLowerCase() === 'application/ld+json';
    const data = structuredData(shouldRender(page.contentType) ? pageDocument(page) : null, pageMetadata(page).finalUrl, settings.maxResponseBytes, jsonLd ? pageHtml(page) : undefined);
    return { data, structuredData: data };
  });
}

async function extractPrice(url, options = {}) {
  const validated = extractionOptions(options);
  const context = normalizePriceContext(options);
  const headers = new Headers(validated.headers);
  if (context.language && !headers.has('accept-language')) headers.set('accept-language', context.language);
  options = { ...options, headers: Object.fromEntries(headers) };
  for (const name of ['productSelector','priceSelector']) if (options[name] !== undefined) validateSelectors([options[name]],name === 'productSelector' ? 'product' : 'price');
  return withCapture(url, options, 'price', page => {
    const documents = [];
    if (shouldRender(page.contentType)) {
      documents.push({ html:page.rawHtml ?? page.rawBody.toString('utf8'),url:page.rawFinalUrl,document:'raw',capturedAt:page.rawCapturedAt });
      if (page.renderedHtml != null) documents.push({ html:page.renderedHtml,url:page.browserFinalUrl || page.rawFinalUrl,document:'rendered',capturedAt:page.renderedCapturedAt,
        ...(page.priceVisibility ? { computedVisibility: page.priceVisibility } : {}) });
    }
    return { data:extractPrices(documents,options) };
  });
}

async function extractTrackerIntelligence(url, options = {}) {
  return withCapture(url, options, 'tracker-intelligence', page => {
    const documents = [];
    if (shouldRender(page.contentType)) {
      documents.push({ html: page.rawHtml ?? page.rawBody.toString('utf8'), url: page.rawFinalUrl, document: 'raw' });
      if (page.renderedHtml != null) documents.push({ html: page.renderedHtml, url: page.browserFinalUrl, document: 'rendered' });
    }
    return { data: trackerIntelligence(documents) };
  });
}

async function extractContacts(url, options, type) {
  extractionOptions(options);
  const includeSelectors = validateSelectors(options.includeSelectors ?? [], 'include');
  const ignoreSelectors = validateSelectors(options.ignoreSelectors ?? [], 'ignore');
  if (type === 'telephone') await contacts.validateDefaultCountry(options.defaultCountry);
  if (type === 'telephone' && options.deobfuscate !== undefined) throw new FetcharyValidationError('deobfuscate is only supported for emails');
  return withCapture(url, options, type, async (page, settings) => {
    const html = shouldRender(page.contentType);
    const content = html ? selectHtml(pageHtml(page), { includeSelectors, ignoreSelectors }) : pageHtml(page);
    const inputs = contacts.contactInputs(content, type, html);
    const data = options.details || type === 'emails' && options.deobfuscate
      ? (await contacts.extractContactDetails(html ? pageHtml(page) : content, type, { html, defaultCountry: options.defaultCountry, deobfuscate: options.deobfuscate, includeSelectors, ignoreSelectors, signal: settings.signal })).map(record => options.details ? record : record.value)
      : type === 'emails' ? contacts.emails(inputs) : await contacts.telephone(inputs, options.defaultCountry, { signal: settings.signal });
    return type === 'emails' ? { data, emails: data } : { data, numbers: data };
  });
}
async function extractEmails(url, options = {}) { return extractContacts(url, options, 'emails'); }
async function extractTelephone(url, options = {}) { return extractContacts(url, options, 'telephone'); }

async function extractFavicon(url, options = {}) {
  extractionOptions(options);
  if (options.all && options.binary) throw new FetcharyValidationError('all cannot be combined with binary favicon output');
  return withCapture(url, options, 'favicon', async (page, settings) => {
    const candidates = [];
    const manifests = new Set();
    const documents = [{ html: page.rawHtml ?? page.rawBody.toString('utf8'), url: page.rawFinalUrl }];
    if (page.renderedHtml != null) documents.unshift({ html: page.renderedHtml, url: page.browserFinalUrl });
    for (const captured of documents) {
      const { document } = parseHTML(captured.html);
      const base = documentBase(document, captured.url);
      for (const link of document.querySelectorAll('link[rel][href]')) {
        const rel = link.getAttribute('rel').toLowerCase().split(/\s+/);
        const target = httpUrl(link.getAttribute('href'), base);
        if (!target) continue;
        if (rel.includes('icon') || rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed') || rel.includes('mask-icon')) {
          candidates.push({ url: target, sizes: link.getAttribute('sizes'), source: rel.includes('icon') ? 'icon' : rel.includes('mask-icon') ? 'mask-icon' : 'apple-touch-icon', priority: rel.includes('mask-icon') ? 1 : 0 });
        }
        if (rel.includes('manifest')) manifests.add(target);
      }
    }
    for (const manifestUrl of [...manifests].slice(0, 8)) {
      try {
        const resource = await readResource(manifestUrl, settings, 1024 * 1024);
        const manifest = JSON.parse(resource.body.toString('utf8'));
        if (!Array.isArray(manifest.icons)) continue;
        for (const icon of manifest.icons) {
          const target = httpUrl(icon?.src, resource.url);
          if (target) candidates.push({ url: target, sizes: icon.sizes, source: 'manifest' });
        }
      } catch {}
    }
    candidates.push({ url: new URL('/favicon.ico', pageMetadata(page).finalUrl).href, source: 'fallback' });
    const selected = await selectImage(candidates, settings, options.binary === true, options.all === true);
    if (options.all) {
      if (!selected.length) throw new FetcharyNotFoundError('no accessible favicon found', { url: page.requestedUrl });
      return { data: selected, images: selected, image: selected[0] };
    }
    if (!selected) throw new FetcharyNotFoundError('no accessible favicon found', { url: page.requestedUrl });
    const { body, ...image } = selected;
    return { data: options.binary ? body : image, image };
  });
}

async function extractProfilePicture(url, options = {}) {
  const requestedUrl = validateUrl(url);
  const vendors = discoverVendors().filter(vendor => typeof vendor.profilePicture === 'function');
  if (!vendors.some(vendor => vendor.matches(requestedUrl))) {
    throw new FetcharyValidationError('profile pictures require a supported social profile URL', { url: requestedUrl });
  }
  return withCapture(requestedUrl, options, 'avatar', async (page, settings) => {
    const vendor = vendors.find(vendor => vendor.matches(requestedUrl));
    if (!vendor.matches(page.rawFinalUrl)) throw new FetcharyNotFoundError('the page redirected outside the supported social platform');
    const raw = vendor.profilePicture(parseHTML(page.rawHtml ?? page.rawBody.toString('utf8')).document, page.rawFinalUrl);
    let rendered = null;
    if (page.renderedHtml != null && vendor.matches(page.browserFinalUrl)) {
      rendered = vendor.profilePicture(parseHTML(page.renderedHtml).document, page.browserFinalUrl);
    }
    const candidates = [...(rendered?.candidates || [])];
    // A raw fallback belongs to this capture's profile, including when the
    // rendered page is a login wall. Never mix different profiles or hosts.
    let rawFallbackAllowed = !page.browserFinalUrl;
    if (page.browserFinalUrl && vendor.matches(page.browserFinalUrl)) {
      const identity = vendor.profilePicture(parseHTML('<html></html>').document, page.browserFinalUrl)?.profile;
      const browserUrl = new URL(page.browserFinalUrl);
      const gated = /^(?:\/accounts)?\/(?:login|signin|signup|authwall|checkpoint|uas|i\/flow\/login)(?:\/|$)/.test(browserUrl.pathname)
        || browserUrl.hostname === 'consent.youtube.com';
      rawFallbackAllowed = identity === raw?.profile || (!identity && gated);
    }
    if (raw && rawFallbackAllowed && (!rendered || rendered.profile === raw.profile)) {
      candidates.push(...raw.candidates);
    }
    const image = await selectImage(candidates, settings);
    if (!image) throw new FetcharyNotFoundError('no accessible profile picture found on this public profile', { url: requestedUrl });
    const profile = rendered?.profile || raw?.profile;
    return { data: { platform: vendor.name, profile, image }, vendor: vendor.name, platform: vendor.name, socialProfile: profile, image };
  });
}


async function extractSelector(url, options = {}, legacyOptions = {}) {
  if (typeof options !== 'string') extractionOptions(options);
  if (typeof options === 'string') options = { ...legacyOptions, selector: options };
  const [selector] = validateSelectors([options.selector], 'include');
  const format = options.format ?? 'text';
  if (!['text','html'].includes(format)) throw new FetcharyValidationError('format must be text or html');
  if (options.attribute !== undefined && (typeof options.attribute !== 'string' || !options.attribute.trim())) throw new FetcharyValidationError('attribute must be a non-empty string');
  return withCapture(url, options, 'selector', page => {
    const document = pageDocument(page);
    const matches = options.all ? [...document.querySelectorAll(selector)] : [document.querySelector(selector)].filter(Boolean);
    const values = matches.map(element => options.attribute ? element.getAttribute(options.attribute) : format === 'html' ? element.outerHTML : htmlToText(element.outerHTML));
    return { data: { matched: matches.length > 0, values }, content: values.filter(value => value !== null).join('\n'), format };
  });
}
function extractLinkCollection(url, options, type) {
  extractionOptions(options);
  const includeSelectors = validateSelectors(options.includeSelectors ?? [], 'include');
  const ignoreSelectors = validateSelectors(options.ignoreSelectors ?? [], 'ignore');
  return withCapture(url, options, type, (page, settings) => {
    const filters = { includeSelectors, ignoreSelectors, maxResponseBytes: options.maxResponseBytes,
      ...(type === 'posts' ? { requestedUrl: page.requestedUrl, maxResponseBytes: settings.maxResponseBytes,
        postResponses: page.postResponses } : {}) };
    if (type === 'links') {
      const sitemap = sitemapLinks(pageHtml(page), pageMetadata(page).finalUrl, filters);
      if (sitemap !== null) return { data: sitemap, links: sitemap };
    }
    const method = { links: pageLinks, documents: documentLinks, videos: videoLinks, posts: postLinks }[type];
    const canExtract = (!['videos', 'posts'].includes(type) || shouldRender(page.contentType))
      && (type !== 'posts' || !accessStatus(page, true));
    const data = canExtract ? method(pageDocument(page), pageMetadata(page).finalUrl, filters) : [];
    return { data, [type]: data };
  });
}
async function extractLinks(url, options = {}) { return extractLinkCollection(url, options, 'links'); }
async function extractDocuments(url, options = {}) { return extractLinkCollection(url, options, 'documents'); }
async function extractVideos(url, options = {}) { return extractLinkCollection(url, options, 'videos'); }
async function extractPosts(url, options = {}) { return extractLinkCollection(url, options, 'posts'); }

async function extractImages(url, options = {}) {
  return withCapture(url, options, 'images', async (page, settings) => {
    const data = imageLinks(pageDocument(page), pageMetadata(page).finalUrl, options);
    const extra = await stylesheetImages(pageHtml(page), pageMetadata(page).finalUrl, { ...settings, sources: options.sources, unique: options.unique, includeStylesheets: options.includeStylesheets });
    const seen = new Set(data.map(image => image.url));
    for (const image of extra) if (options.unique === false || !seen.has(image.url)) { data.push(image); seen.add(image.url); }
    return { data, images: data };
  });
}
async function extractSocialLinks(url, options = {}) {
  extractionOptions(options);
  if (options.platform !== undefined && !Object.hasOwn(domains, options.platform === 'twitter' ? 'x' : options.platform)) throw new FetcharyValidationError('unsupported social platform');
  return withCapture(url, options, 'social-links', page => { const data = socialLinks(pageDocument(page), pageMetadata(page).finalUrl, options); return { data, links: data }; });
}
async function extractSocialInsights(url, options = {}) {
  return withCapture(url, options, 'social-insights', page => {
    const finalUrl = pageMetadata(page).finalUrl;
    const insightUrl = classifyUrl(page.requestedUrl).kind === 'unknown' ? finalUrl : page.requestedUrl;
    const requested = classifyUrl(insightUrl);
    const document = pageDocument(page);
    let data;
    const blocked = accessStatus(page);
    let mismatch = requested.id !== null && !sameEntity(insightUrl, finalUrl);
    const canonical = httpUrl(document.querySelector('link[rel="canonical"]')?.getAttribute('href') || document.querySelector('meta[property="og:url"]')?.getAttribute('content'), finalUrl);
    if (canonical && !sameEntity(canonical, insightUrl)) {
      // YouTube /@handle and /channel/id aliases are accepted only when both
      // captured URLs are channels; raw requests and redirects still agree.
      const alias = requested.platform === 'youtube' && requested.kind === 'channel'
        && new URL(insightUrl).pathname.startsWith('/@') && /^\/channel\//.test(new URL(canonical).pathname)
        && classifyUrl(canonical).platform === 'youtube';
      const canonicalIdentity = classifyUrl(canonical);
      const telegramAlias = requested.platform === 'telegram' && requested.kind === 'post' && canonicalIdentity.platform === 'telegram'
        && canonicalIdentity.kind === 'channel' && requested.id.split('/')[0] === canonicalIdentity.id
        && [...document.querySelectorAll('.tgme_widget_message[data-post]')].some(widget => require('../vendors/telegram').telegramPostUrl(widget, insightUrl));
      if (!alias && !telegramAlias) mismatch = true;
    }
    const vendor = discoverVendors().find(vendor => vendor.name === requested.platform);
    if (blocked || mismatch || !vendor?.socialInsights) {
      data = insightBuilder(insightUrl).finish(blocked || (mismatch ? 'unavailable' : 'unsupported'));
      if (mismatch && !blocked) data.unavailable = Object.fromEntries(Object.keys(data.metrics).map(name => [name, 'identity_mismatch']));
    } else {
      try { data = vendor.socialInsights(document, insightUrl, { finalUrl }); } catch {
        data = insightBuilder(insightUrl).finish('extraction_error');
      }
    }
    if (blocked === 'login_required' && vendor?.followerCountFromRaw && sameEntity(page.rawFinalUrl, insightUrl)) {
      const count = vendor.followerCountFromRaw(parseHTML(page.rawHtml ?? page.rawBody.toString('utf8')).document, page.rawFinalUrl, finalUrl);
      if (count !== null) {
        const builder = insightBuilder(insightUrl, ['followers']);
        builder.set('followers', count, 'vendor', 'followerCountFromRaw', null);
        data = builder.finish('login_required');
      }
    } else if (page.renderedHtml != null && !blocked && !mismatch && vendor?.socialInsights && !['extraction_error','unsupported'].includes(data.status) && sameEntity(page.rawFinalUrl, insightUrl)) {
      const rawDocument = parseHTML(page.rawHtml ?? page.rawBody.toString('utf8')).document;
      const rawCanonical = httpUrl(rawDocument.querySelector('link[rel="canonical"]')?.getAttribute('href'), page.rawFinalUrl);
      if (!rawCanonical || sameEntity(rawCanonical, insightUrl)) {
        const raw = vendor.socialInsights(rawDocument, insightUrl);
        for (const [metric, value] of Object.entries(raw.metrics)) if (value !== null && data.metrics[metric] === null) {
          data.metrics[metric] = value;
          data.sources[metric] = { ...raw.sources[metric], field: `rawHTTP:${raw.sources[metric].field}` };
          delete data.unavailable[metric];
        }
        if (Object.values(data.metrics).some(value => value !== null)) data.status = Object.values(data.unavailable).every(reason => reason === 'unsupported') ? 'available' : 'partial';
      }
    }
    return { data, vendor: data.platform, followers: data.metrics.followers ?? data.metrics.subscribers };
  }).catch(error => {
    if (!(error instanceof FetcharyFetchError || error instanceof FetcharyBrowserError) || !error.linkedin && ![401,403,429].includes(error.status)) throw error;
    const requestedUrl = validateUrl(url);
    const data = insightBuilder(requestedUrl).finish(error.linkedin?.state === 'login_required' || error.status === 401 ? 'login_required' : error.linkedin && !['rate_limited','access_denied','challenge','permission_denied'].includes(error.linkedin.state) ? 'extraction_error' : 'blocked');
    return { requestedUrl, finalUrl: requestedUrl, rawFinalUrl: requestedUrl, extractedAt: new Date().toISOString(), capturedAt: null,
      captureMode: error instanceof FetcharyBrowserError ? 'browser' : 'http', status: error.status ?? 0, contentType: null, dismissedOverlays: [], cache: { hit: false, ageMs: 0, ttlMs: validateCacheTtl(options.cacheTtlMs) },
      consent: consentMetadata({ detected: false, provider: null }, options.consent ?? 'reject'),
      ...(error.profile ? { profile: structuredClone(error.profile) } : {}),
      ...(error.linkedin ? { linkedin: { ...error.linkedin } } : {}),
      type: 'social-insights', data, vendor: data.platform, followers: null };
  });
}
const extractSocialAvatar = extractProfilePicture;

async function extract(url, options = {}) {
  extractionOptions(options);
  const type = options.type ?? (options.format === 'text' ? 'text' : 'html');
  if (options.format !== undefined && !['text','html'].includes(options.format)) throw new FetcharyValidationError('format must be text or html');
  const methods = { text: extractText, html: extractHtml, favicon: extractFavicon, images: extractImages, videos: extractVideos, posts: extractPosts, avatar: extractSocialAvatar,
    selector: extractSelector, 'social-links': extractSocialLinks, 'social-insights': extractSocialInsights, emails: extractEmails, telephone: extractTelephone, links: extractLinks, documents: extractDocuments, metadata: extractMetadata, 'structured-data': extractStructuredData, 'tracker-intelligence': extractTrackerIntelligence, price:extractPrice };
  if (!types.includes(type)) throw new FetcharyValidationError(`unknown extraction type: ${type}`);
  return methods[type](url, options);
}
function clearCache() { sharedCaptureCache.clear(); }
function createExtractor(options = {}) {
  const settings = extractionOptions(options);
  const cache = createCaptureCache({ maxEntries: options.maxEntries, maxCacheBytes: options.maxCacheBytes });
  const manager = options[profileManagerOption] || createProfileManager();
  let defaults = { ...options, ...validateProfileOptions(options), headers: settings.headers, blockedResourceTypes: settings.blockedResourceTypes };
  defaults.domainOptions = domainRules(options.domainOptions, defaults, extractionOptions);
  const jobs = createJobRegistry({ maxCompletedJobs: options.maxCompletedJobs,
    execute: (task, signal, wait) => task.extractionType === 'analyse'
      ? analyse(task.url, { ...task.options, signal, [waitKey]: wait })
      : extract(task.url, { ...task.options, type: task.extractionType, signal, [waitKey]: wait }),
  });
  const client = {
    clearCache: () => cache.clear(),
    getCacheStats: () => cache.stats(),
    createJob(jobOptions) {
      // Capture configuration now; keep the owning client's cache and rotation
      // manager so job work has the same isolation as ordinary client calls.
      const capturedDefaults = snapshot(defaults);
      return jobs.create(jobOptions, (overrides, task) => {
        const effective = snapshot(optionsForDomain(task.url, capturedDefaults, overrides));
        const validated = extractionOptions(effective);
        return { ...effective, ...validateProfileOptions(effective), headers: validated.headers,
          blockedResourceTypes: validated.blockedResourceTypes, [clientCache]: cache, [profileManagerOption]: manager };
      });
    },
    getJob: id => jobs.get(id),
    listJobs: () => jobs.list(),
    removeJob: id => jobs.remove(id),
    clearJobs: () => jobs.clear(),
    configure(updates) {
      validateOptionsObject(updates);
      for (const name of ['maxEntries', 'maxCacheBytes', 'maxCompletedJobs']) if (Object.hasOwn(updates, name)) throw new FetcharyValidationError(`${name} can only be set when creating an extractor`);
      const next = mergeOptions(defaults, updates);
      const settings = extractionOptions(next);
      const rules = domainRules(next.domainOptions, next, extractionOptions);
      defaults = { ...next, ...validateProfileOptions(next), headers: settings.headers, blockedResourceTypes: settings.blockedResourceTypes, domainOptions: rules };
      return client;
    },
  };
  const configured = (url, overrides) => { validateOptionsObject(overrides); return { ...optionsForDomain(url, defaults, overrides),
    [clientCache]: cache, [profileManagerOption]: manager }; };
  for (const [name, method] of Object.entries({ analyse, extract, extractText, extractHtml, extractFavicon, extractImages, extractVideos, extractPosts, extractSocialLinks, extractSocialAvatar, extractProfilePicture, extractSocialInsights, extractEmails, extractTelephone, extractLinks, extractDocuments, extractMetadata, extractStructuredData, extractTrackerIntelligence, extractPrice })) client[name] = async (url, overrides = {}) => method(url, configured(url, overrides));
  client.extractSelector = async (url, selectorOrOptions = {}, overrides = {}) => typeof selectorOrOptions === 'string'
    ? extractSelector(url, { ...configured(url, overrides), selector: selectorOrOptions })
    : extractSelector(url, configured(url, selectorOrOptions));
  return client;
}
module.exports = { analyse, extract, extractText, extractHtml, extractFavicon, extractImages, extractVideos, extractPosts, extractSelector, extractSocialLinks, extractEmails, extractTelephone, extractLinks, extractDocuments, extractMetadata, extractStructuredData, extractTrackerIntelligence, extractPrice,
  extractSocialAvatar, extractProfilePicture, extractSocialInsights, createExtractor, clearCache };
