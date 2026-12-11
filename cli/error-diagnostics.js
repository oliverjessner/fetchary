'use strict';

const PHASES = new Set(['launch', 'navigation', 'post-load-wait', 'snapshot', 'cookies', 'resource', 'install', 'login']);
const TARGET_TYPES = new Set(['page', 'tab', 'iframe', 'worker', 'service_worker', 'shared_worker', 'other']);
const REASONS = new Set([
  'too many redirects', 'response exceeds maxResponseBytes', 'rendered HTML exceeds maxResponseBytes',
  'browser resource budget exceeded', 'browser request metadata budget exceeded',
  'browser capture timed out', 'request timed out', 'DNS lookup timed out',
  'extraction aborted', 'analysis aborted', 'session operation aborted',
  'fetch returned an invalid response', 'invalid rendered HTML snapshot', 'unsupported navigation scheme',
  'private and internal network targets are disabled', 'url must be an absolute HTTP(S) URL',
  'url must use http or https without embedded credentials', 'could not read complete browser request body',
  'browser implementation must support guarded request interception',
  'native browser transport requires HTTPS', 'native browser transport requires a CDP session',
  'native browser transport requires browser target interception', 'could not read native browser document',
  'native browser resource request failed', 'native browser resource failed',
  'native browser capture does not support additional targets', 'native browser capture does not support WebSockets',
  'native browser capture does not support EventSource streams',
  'could not import saved session into the browser context', 'could not import browser cookies into the browser context',
  'could not import cookieFile into the browser context',
  'invalid CONNECT authority', 'invalid CONNECT port', 'invalid CONNECT destination',
]);
const CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'ECONNRESET', 'ECONNREFUSED',
  'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH', 'ABORT_ERR',
  'ERR_NETWORK_SOCKET_CLOSED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED', 'ERR_TLS_DH_PARAM_SIZE',
]);
const CHROMIUM_CODES = new Set([
  'ERR_ABORTED', 'ERR_ACCESS_DENIED', 'ERR_ADDRESS_INVALID', 'ERR_ADDRESS_UNREACHABLE',
  'ERR_BLOCKED_BY_CLIENT', 'ERR_BLOCKED_BY_CSP', 'ERR_BLOCKED_BY_RESPONSE', 'ERR_CACHE_MISS',
  'ERR_CERT_AUTHORITY_INVALID', 'ERR_CERT_COMMON_NAME_INVALID', 'ERR_CERT_DATE_INVALID',
  'ERR_CERT_INVALID', 'ERR_CERT_REVOKED', 'ERR_CERTIFICATE_TRANSPARENCY_REQUIRED',
  'ERR_CONNECTION_ABORTED', 'ERR_CONNECTION_CLOSED', 'ERR_CONNECTION_FAILED',
  'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_CONNECTION_TIMED_OUT',
  'ERR_DNS_SERVER_FAILED', 'ERR_EMPTY_RESPONSE', 'ERR_FAILED', 'ERR_HTTP2_PROTOCOL_ERROR',
  'ERR_INTERNET_DISCONNECTED', 'ERR_INVALID_AUTH_CREDENTIALS', 'ERR_INVALID_RESPONSE',
  'ERR_NAME_NOT_RESOLVED', 'ERR_NETWORK_CHANGED', 'ERR_NETWORK_ACCESS_DENIED',
  'ERR_PROXY_AUTH_UNSUPPORTED', 'ERR_PROXY_CERTIFICATE_INVALID', 'ERR_PROXY_CONNECTION_FAILED',
  'ERR_SOCKS_CONNECTION_FAILED', 'ERR_SSL_PROTOCOL_ERROR', 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH',
  'ERR_TIMED_OUT', 'ERR_TOO_MANY_REDIRECTS', 'ERR_TUNNEL_CONNECTION_FAILED',
  'ERR_UNEXPECTED_PROXY_AUTH', 'ERR_UNKNOWN_URL_SCHEME', 'ERR_UNSAFE_PORT',
]);
const OPERATIONS = new Set([
  'Target.getTargetInfo', 'Target.getTargets', 'Target.setDiscoverTargets', 'Target.setAutoAttach',
  'Target.autoAttachRelated', 'Target.closeTarget', 'Target.attachToTarget', 'Target.detachFromTarget',
  'Browser.setDownloadBehavior', 'Browser.getVersion',
  'Runtime.runIfWaitingForDebugger', 'Runtime.evaluate', 'Runtime.callFunctionOn', 'Runtime.enable',
  'Network.enable', 'Network.setBypassServiceWorker', 'Network.getResponseBody', 'Network.setCacheDisabled',
  'Network.setUserAgentOverride', 'Network.setExtraHTTPHeaders',
  'Emulation.setDeviceMetricsOverride', 'Emulation.setTouchEmulationEnabled', 'Emulation.setTimezoneOverride',
  'Emulation.setLocaleOverride', 'Emulation.setEmulatedMedia',
  'Fetch.enable', 'Fetch.disable', 'Fetch.continueRequest', 'Fetch.failRequest', 'Fetch.fulfillRequest',
  'Fetch.getResponseBody', 'Fetch.takeResponseBodyAsStream',
  'Page.navigate', 'Page.getFrameTree', 'Page.createIsolatedWorld', 'Page.captureScreenshot', 'Page.enable',
  'Page.setLifecycleEventsEnabled', 'Page.addScriptToEvaluateOnNewDocument', 'Page.stopLoading',
  'DOM.getDocument', 'DOM.describeNode', 'DOM.resolveNode', 'DOM.getBoxModel',
  'Security.setIgnoreCertificateErrors', 'Input.dispatchMouseEvent',
]);
const read = (value, key) => { try { return value[key]; } catch { return undefined; } };

function errorDiagnostics(error) {
  const result = {};
  const linkedin = require('../src/capture/linkedin').safeLinkedInState(read(error, 'linkedin'));
  if (linkedin) result.linkedin = linkedin;
  const seen = new Set();
  let current = error;
  // Only inspect the supplied error and its accessible causes. Authenticated
  // errors have already discarded their original transport error at this point.
  while (current && ['object', 'function'].includes(typeof current) && seen.size < 8 && !seen.has(current)) {
    seen.add(current);
    const phase = read(current, 'phase');
    const status = read(current, 'status');
    const code = read(current, 'code');
    const targetType = read(current, 'targetType');
    const name = read(current, 'name');
    const message = read(current, 'message');
    if (result.phase === undefined && PHASES.has(phase)) result.phase = phase;
    if (result.status === undefined && Number.isInteger(status) && (status >= 100 && status <= 599 || status === 999)) result.status = status;
    if (result.code === undefined && CODES.has(code)) result.code = code;
    if (result.targetType === undefined && TARGET_TYPES.has(targetType)) result.targetType = targetType;
    let reason;
    let operation;
    if (REASONS.has(message)) reason = message;
    if (typeof message === 'string') {
      const bounded = message.slice(0, 4096);
      const protocol = bounded.match(/^Protocol error \(([A-Za-z]{1,32}\.[A-Za-z]{1,64})\):/);
      if (protocol) {
        reason = 'protocol_error';
        if (OPERATIONS.has(protocol[1])) operation = protocol[1];
      } else {
        const network = bounded.match(/(?:^|[\s(:])net::(ERR_[A-Z0-9_]{1,80})(?=$|[\s,);])/);
        if (network && CHROMIUM_CODES.has(network[1])) reason = `net::${network[1]}`;
      }
    }
    if (name === 'TimeoutError') reason = 'browser_timeout';
    else if (name === 'AbortError' && reason === undefined) reason = 'extraction aborted';
    if (reason !== undefined) {
      result.reason = reason;
      delete result.operation;
      if (operation !== undefined && reason === 'protocol_error') result.operation = operation;
    }
    current = read(current, 'cause');
  }
  return result;
}

module.exports = { errorDiagnostics };
