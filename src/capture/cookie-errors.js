'use strict';

const { FetcharyValidationError, FetcharyNotFoundError, FetcharyFetchError, FetcharyBrowserError } = require('../errors');

// Transport/browser errors may serialize a request URL, cookie header or even
// response data. Only exact, known internal reasons may cross this boundary.
const SAFE_REASONS = new Set([
  'too many redirects',
  'response exceeds maxResponseBytes',
  'rendered HTML exceeds maxResponseBytes',
  'browser resource budget exceeded',
  'browser capture timed out',
  'request timed out',
  'DNS lookup timed out',
  'extraction aborted',
  'analysis aborted',
  'session operation aborted',
  'fetch returned an invalid response',
  'invalid rendered HTML snapshot',
  'unsupported navigation scheme',
  'private and internal network targets are disabled',
  'url must be an absolute HTTP(S) URL',
  'url must use http or https without embedded credentials',
  'could not read complete browser request body',
  'browser implementation must support guarded request interception',
  'native browser transport requires HTTPS',
  'native browser transport requires a CDP session',
  'could not read native browser document',
  'native browser resource request failed',
  'native browser transport requires browser target interception',
  'native browser capture does not support additional targets',
  'native browser capture does not support WebSockets',
  'native browser capture does not support EventSource streams',
  'browser request metadata budget exceeded',
  'could not import saved session into the browser context',
  'could not import browser cookies into the browser context',
  'could not import cookieFile into the browser context',
]);
const SAFE_PHASES = new Set(['launch', 'navigation', 'post-load-wait', 'snapshot', 'cookies', 'resource', 'install']);
const SAFE_TARGET_TYPES = new Set(['page', 'tab', 'iframe', 'worker', 'service_worker', 'shared_worker', 'other']);
const SAFE_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'ECONNRESET', 'ECONNREFUSED',
  'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH', 'ABORT_ERR',
  'ERR_NETWORK_SOCKET_CLOSED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED', 'ERR_TLS_DH_PARAM_SIZE',
]);
const read = (value, key) => { try { return value?.[key]; } catch { return undefined; } };

function sanitizeCookieError(error) {
  let Type = Error;
  let message = 'authenticated extraction failed';
  for (const [Candidate, description] of [
    [FetcharyValidationError, 'authenticated request validation failed'],
    [FetcharyNotFoundError, 'requested data was not found'],
    [FetcharyFetchError, 'authenticated request failed'],
    [FetcharyBrowserError, 'authenticated browser capture failed'],
  ]) {
    if (error instanceof Candidate) { Type = Candidate; message = description; break; }
  }
  let reason; let status; let phase; let code; let targetType; let timedOut = false; let aborted = false;
  let current = error;
  const seen = new Set();
  while (current && typeof current === 'object' && seen.size < 8 && !seen.has(current)) {
    seen.add(current);
    const candidateReason = read(current, 'message');
    const candidateStatus = read(current, 'status');
    const candidatePhase = read(current, 'phase');
    const candidateCode = read(current, 'code');
    const candidateTargetType = read(current, 'targetType');
    timedOut ||= read(current, 'name') === 'TimeoutError';
    aborted ||= read(current, 'name') === 'AbortError';
    if (reason === undefined && SAFE_REASONS.has(candidateReason)) reason = candidateReason;
    if (status === undefined && Number.isInteger(candidateStatus)
      && (candidateStatus >= 100 && candidateStatus <= 599 || candidateStatus === 999)) status = candidateStatus;
    if (phase === undefined && SAFE_PHASES.has(candidatePhase)) phase = candidatePhase;
    if (code === undefined && SAFE_CODES.has(candidateCode)) code = candidateCode;
    if (targetType === undefined && SAFE_TARGET_TYPES.has(candidateTargetType)) targetType = candidateTargetType;
    current = read(current, 'cause');
  }
  if (reason === undefined && timedOut) reason = 'request timed out';
  else if (reason === undefined && aborted) reason = 'extraction aborted';
  if (reason) message += `: ${reason}`;
  else if (status !== undefined) message += ` (HTTP ${status})`;
  // Recreate rather than mutate: raw .url, .stack, causes and arbitrary error
  // properties must not survive, including on caller-supplied typed errors.
  const safe = new Type(message);
  if (status !== undefined) safe.status = status;
  if (phase !== undefined) safe.phase = phase;
  if (code !== undefined) safe.code = code;
  if (targetType !== undefined) safe.targetType = targetType;
  const linkedin = require('./linkedin').safeLinkedInState(read(error, 'linkedin'));
  if (linkedin) safe.linkedin = linkedin;
  if (read(error, 'cause') !== undefined && (reason !== undefined || code !== undefined)) {
    const cause = new Error(reason || 'request failed');
    if (code !== undefined) cause.code = code;
    Object.defineProperty(safe, 'cause', { value: cause, writable: true, configurable: true });
  }
  return safe;
}

module.exports = { sanitizeCookieError };
