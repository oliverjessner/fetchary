'use strict';

const { FetcharyValidationError, FetcharyFetchError, FetcharyBrowserError, FetcharyNotFoundError } = require('../errors');
const ERROR_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA']);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const PHASES = new Set(['launch', 'navigation', 'post-load-wait', 'snapshot', 'cookies']);
function read(value, key) { try { return value[key]; } catch { return undefined; } }
function instance(value, Type) { try { return value instanceof Type; } catch { return false; } }

// Classify using trusted classes/status and a bounded cause chain. Raw messages,
// stacks and cause objects never enter notifications: custom transports may put
// credentials or response bodies in any of them.
function normalizeJobError(error, { cancelled = false, fatal = false } = {}) {
  const linkedin = require('../capture/linkedin').safeLinkedInState(read(error, 'linkedin'));
  const chain = [];
  let current = error;
  const seen = new Set();
  while (current && typeof current === 'object' && chain.length < 8 && !seen.has(current)) {
    const entry = {};
    for (const key of ['status', 'name', 'code', 'message', 'phase']) {
      const value = read(current, key);
      if (typeof value === 'string' || typeof value === 'number') entry[key] = value;
    }
    chain.push(entry); seen.add(current); current = read(current, 'cause');
  }
  const status = chain.map(value => value.status).find(value => Number.isInteger(value) && (value >= 100 && value <= 599 || value === 999));
  const knownName = instance(error, FetcharyValidationError) ? 'FetcharyValidationError'
    : instance(error, FetcharyBrowserError) ? 'FetcharyBrowserError'
      : instance(error, FetcharyFetchError) ? 'FetcharyFetchError'
        : instance(error, FetcharyNotFoundError) ? 'FetcharyNotFoundError' : 'Error';
  let code; let message;
  if (fatal) {
    code = 'FATAL_JOB_ERROR'; message = 'Job execution failed';
  } else if (cancelled || chain.some(value => value.name === 'AbortError' || value.code === 'ABORT_ERR')) {
    code = 'CANCELLED'; message = 'Extraction cancelled';
  } else if (linkedin?.state === 'login_required' || status === 401 || status === 407 || chain.some(value => value.phase === 'cookies')) {
    code = 'AUTHENTICATION_ERROR'; message = 'Authentication could not be completed';
  } else if (['rate_limited', 'challenge', 'access_denied', 'permission_denied'].includes(linkedin?.state) || status === 403 || status === 429 || status === 999 || chain.some(value => /captcha|access restriction|access denied|rate.limit/i.test(String(value.message || '')))) {
    code = 'ACCESS_RESTRICTED'; message = 'Access restricted or rate limited';
  } else if (chain.some(value => TIMEOUT_CODES.has(value.code) || value.name === 'TimeoutError' || /timed?\s*out|timeout/i.test(String(value.message || '')))) {
    code = 'TIMEOUT'; message = 'Extraction timed out';
  } else if (chain.some(value => /maxResponseBytes|resource budget|size limit|exceeds.*limit|too large|oversized/i.test(String(value.message || '')))) {
    code = 'RESOURCE_LIMIT'; message = 'Extraction exceeded a resource limit';
  } else if (chain.some(value => ERROR_CODES.has(value.code) || /could not resolve|DNS lookup/i.test(String(value.message || '')))) {
    code = 'DNS_ERROR'; message = 'DNS lookup failed';
  } else if (instance(error, FetcharyValidationError)) {
    code = 'VALIDATION_ERROR'; message = 'Extraction configuration or target is invalid';
  } else if (status !== undefined) {
    code = 'HTTP_ERROR'; message = 'HTTP request failed';
  } else if (instance(error, FetcharyBrowserError)) {
    code = 'BROWSER_ERROR'; message = 'Browser extraction failed';
  } else {
    code = 'EXTRACTION_ERROR'; message = 'Extraction failed';
  }
  const phase = chain.map(value => value.phase).find(value => PHASES.has(value));
  return { name: knownName, code, message, ...(status === undefined ? {} : { status }),
    ...(phase === undefined ? {} : { phase }), retryable: false, ...(linkedin ? { linkedin } : {}) };
}

module.exports = { normalizeJobError };
