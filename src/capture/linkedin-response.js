'use strict';

const { parseHTML } = require('linkedom');
const { isVisible } = require('../metrics/insights');

function isLinkedInUrl(value) {
  try { const host = new URL(value).hostname.replace(/\.$/, '').toLowerCase();
    return host === 'linkedin.com' || host.endsWith('.linkedin.com') || host === 'licdn.com' || host.endsWith('.licdn.com');
  } catch { return false; }
}

function isOptionalLinkedInTelemetry(request) {
  try {
    if (request.isNavigationRequest()) return false;
    const url = new URL(request.url());
    return url.hostname === 'snap.licdn.com' && /\/insight(?:\.min)?\.js$/.test(url.pathname)
      || url.hostname === 'px.ads.linkedin.com' && /^\/collect\/?$/.test(url.pathname);
  } catch { return false; }
}

// Only representation-neutral tracking parameters are discarded. Hosts, locale,
// tabs and access-bearing query parameters remain distinct cache resources.
function linkedInResourceKey(value) {
  const url = new URL(value);
  url.hash = '';
  for (const key of ['trk', 'trkInfo', 'trackingId', 'lipi']) url.searchParams.delete(key);
  if (/^\/(?:in|company|school|showcase)\/[^/]+\/$/.test(url.pathname)) url.pathname = url.pathname.slice(0, -1);
  url.searchParams.sort();
  return url.href;
}

function retryAfterMs(value, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const delay = Number(text) * 1000;
    return Number.isSafeInteger(delay) && delay <= 8.64e15 - now ? delay : null;
  }
  // Date.parse also accepts numbers and arbitrary prose; those are not HTTP dates.
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day)?,?\s/i.test(text)) return null;
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

const NEXT = Object.freeze({
  rate_limited: 'wait', transient_error: 'retry_later', network_error: 'check_network',
  login_required: 'sign_in', permission_denied: 'check_permissions', challenge: 'complete_challenge',
  access_denied: 'check_access', not_found: 'check_url', unknown_response: 'inspect_response',
  request_budget: 'reduce_job_scope', deadline_exceeded: 'retry_later', retry_budget: 'retry_later',
  extraction_failed: 'inspect_response',
});

function issue(state, status, reason) {
  return { state, ...(status == null ? {} : { status }), reason,
    retryable: ['rate_limited', 'transient_error', 'network_error'].includes(state), nextAction: NEXT[state] };
}

function classifyLinkedInResponse({ url, status, headers, body, document = true }) {
  if (!isLinkedInUrl(url)) return null;
  const head = headers instanceof Headers ? headers : new Headers(headers);
  const location = head.get('location');
  let pathname = new URL(url).pathname;
  if (location && status >= 300 && status < 400) {
    try { pathname = new URL(location, url).pathname; } catch {}
  }
  if (status === 429) return issue('rate_limited', status, 'http_429');
  if (status === 999) return issue('access_denied', status, 'http_999');
  if (status >= 500 && status <= 599) return issue('transient_error', status, 'http_5xx');
  if (status === 401 || status === 407) return issue('login_required', status, 'http_authentication');
  if (/^\/(?:checkpoint|challenge)(?:\/|$)/i.test(pathname)) return issue('challenge', status, 'checkpoint_url');
  if (/^\/(?:login|signin|authwall|signup|uas)(?:\/|$)/i.test(pathname)) return issue('login_required', status, 'login_url');
  if (status === 404 || status === 410) return issue('not_found', status, 'http_not_found');
  const text = body == null ? '' : Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
  if (status === 403 || status === 451) {
    return issue(/insufficient.{0,30}(?:permission|scope)|not authorized|permission denied/i.test(text)
      ? 'permission_denied' : 'access_denied', status, 'http_forbidden');
  }
  if (status >= 400) return issue('unknown_response', status, 'unexpected_http_status');
  if (!document || !text || !/<[a-z!][\s\S]*>/i.test(text)) return null;
  const dom = parseHTML(text).document;
  const title = dom.querySelector('title')?.textContent?.trim() || '';
  const present = selector => [...dom.querySelectorAll(selector)].some(isVisible);
  if (/captcha|security verification|verify.*(?:human|identity)|just a moment|attention required/i.test(title)
    || present('#challenge-form, [id^="cf-chl-"], .g-recaptcha, .h-captcha, iframe[src*="captcha"], form[action*="/checkpoint"]')) {
    return issue('challenge', status, 'challenge_document');
  }
  if (/access denied|request denied|temporarily restricted/i.test(title)) return issue('access_denied', status, 'denied_document');
  const content = present('.top-card-layout, .pv-top-card, [componentkey$="Topcard"], article, .org-top-card-summary-info-list__info-item');
  if (/^(?:sign in|log in|login|join linkedin|linkedin login|bei linkedin anmelden)/i.test(title)
    || !content && present('input[type="password"], form[action*="/uas/login"]')) return issue('login_required', status, 'login_document');
  if (/^(?:error|oops|something went wrong|page not found|seite nicht gefunden)\b/i.test(title)) return issue('unknown_response', status, 'error_document');
  return null;
}

module.exports = { isLinkedInUrl, isOptionalLinkedInTelemetry, linkedInResourceKey, retryAfterMs, classifyLinkedInResponse, issue };
