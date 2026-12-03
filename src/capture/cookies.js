'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { isIP } = require('node:net');
const { FetcharyValidationError, FetcharyFetchError } = require('../errors');

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_COOKIES = 3000;
const MAX_EXPIRES = 253402300799;
const fail = message => { throw new FetcharyValidationError(message); };
const hostname = url => new URL(url).hostname.toLowerCase().replace(/\.$/, '');
// HostOnly affects delivery, but is not part of a cookie's replacement key.
const cookieKey = cookie => JSON.stringify([cookie.domain, cookie.path, cookie.name]);
const domainMatches = (host, domain) => host === domain || !isIP(host.replace(/^\[|\]$/g, '')) && host.endsWith(`.${domain}`);
const pathMatches = (path, scope) => path === scope || path.startsWith(scope) && (scope.endsWith('/') || path[scope.length] === '/');

function normalizeCookie(input, index, source) {
  const invalid = () => fail(`invalid ${source} entry ${index + 1}`);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const { name, value } = input;
  if (typeof name !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || typeof value !== 'string' || name.length + value.length > 4096) return invalid();
  if (value === '"') return invalid();
  const unquoted = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  if (!/^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/.test(unquoted)) return invalid();
  if (input.partitionKey != null || input.partitioned === true) fail(`partitioned cookies are not supported by ${source}`);
  for (const field of ['hostOnly','secure','httpOnly','session']) if (input[field] !== undefined && typeof input[field] !== 'boolean') return invalid();
  if (typeof input.domain !== 'string' || !input.domain || /[\s/@?#\\%]/.test(input.domain)) return invalid();
  let domain; const rawDomain = input.domain.replace(/^\./, '').replace(/\.$/, '');
  // URL parsing removes a default :80 port, so reject ports before parsing.
  if (rawDomain.includes(':') && !(rawDomain.startsWith('[') && rawDomain.endsWith(']') && isIP(rawDomain.slice(1,-1)) === 6)) return invalid();
  try {
    const url = new URL(`http://${rawDomain}`);
    if (url.port || url.pathname !== '/') return invalid();
    domain = hostname(url);
  } catch { return invalid(); }
  const ip = isIP(domain.replace(/^\[|\]$/g, ''));
  if (!ip && !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return invalid();
  const hostOnly = ip ? true : input.hostOnly ?? !input.domain.startsWith('.');
  const path = input.path ?? '/';
  if (typeof path !== 'string' || !path.startsWith('/') || /[\x00-\x20\x7F]/.test(path)) return invalid();
  const secure = input.secure ?? false; const httpOnly = input.httpOnly ?? false;
  if (name.startsWith('__Secure-') && !secure || name.startsWith('__Host-') && (!secure || !hostOnly || path !== '/')) return invalid();
  const expiration = input.expirationDate ?? input.expires;
  let expires = null;
  if (!input.session && expiration !== undefined && expiration !== -1) {
    if (typeof expiration !== 'number' || !Number.isFinite(expiration) || expiration < 0 || expiration > MAX_EXPIRES) return invalid();
    expires = Math.floor(expiration);
  }
  const sameSiteValues = { strict:'Strict', lax:'Lax', none:'None', no_restriction:'None', unspecified:undefined };
  const key = typeof input.sameSite === 'string' ? input.sameSite.toLowerCase() : undefined;
  if (input.sameSite !== undefined && (key === undefined || !Object.hasOwn(sameSiteValues, key))) return invalid();
  const sameSite = key === undefined ? undefined : sameSiteValues[key];
  if (sameSite === 'None' && !secure) return invalid();
  return { name, value, domain, hostOnly, path, secure, httpOnly, expires, ...(sameSite ? { sameSite } : {}) };
}

function parseCookieFile(text) {
  text = text.replace(/^\uFEFF/, '');
  let entries;
  if (/^[\s]*[\[{]/.test(text)) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { fail('cookieFile contains invalid JSON'); }
    entries = Array.isArray(parsed) ? parsed : parsed?.cookies;
    if (!Array.isArray(entries)) fail('cookieFile JSON must be an array or an object containing cookies');
  } else {
    entries = [];
    for (let line of text.split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('#') && !line.startsWith('#HttpOnly_')) continue;
      const httpOnly = line.startsWith('#HttpOnly_');
      if (httpOnly) line = line.slice(10);
      const fields = line.split('\t');
      if (fields.length !== 7 || !['TRUE','FALSE'].includes(fields[1]) || !['TRUE','FALSE'].includes(fields[3]) || !/^\d+$/.test(fields[4])) fail('cookieFile must use the Netscape tab-separated format or JSON');
      entries.push({ domain:fields[0], hostOnly:fields[1] === 'FALSE', path:fields[2], secure:fields[3] === 'TRUE',
        expires:Number(fields[4]), session:Number(fields[4]) === 0, name:fields[5], value:fields[6], httpOnly });
    }
  }
  return normalizeCookies(entries);
}

function normalizeCookies(entries, source = 'cookieFile') {
  if (entries.length > MAX_COOKIES) fail(`${source} exceeds ${MAX_COOKIES} cookies`);
  const unique = new Map();
  entries.forEach((entry, index) => {
    const cookie = normalizeCookie(entry, index, source);
    unique.set(cookieKey(cookie), cookie);
  });
  return [...unique.values()];
}

function responseCookies(headers) {
  // Prefer separate header fields. Some custom transports only expose a folded
  // value: split at the next cookie-name=, never at the comma inside Expires.
  const separate = headers?.getSetCookie?.();
  if (Array.isArray(separate)) return separate.filter(value => typeof value === 'string');
  const folded = headers?.get?.('set-cookie');
  return typeof folded === 'string' ? folded.split(/,\s*(?=[!#$%&'*+.^_`|~0-9A-Za-z-]+\s*=)/) : [];
}

function cookieDate(value) {
  // RFC 6265 cookie-date tokens, including legacy two-digit years. Date.parse
  // also accepts unrelated strings such as "0", which must not delete cookies.
  let time; let day; let month; let year;
  const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  for (const token of value.split(/[\x09\x20-\x2F\x3B-\x40\x5B-\x60\x7B-\x7E]+/)) {
    let match;
    if (!time && (match = /^(\d{1,2}):(\d{1,2}):(\d{1,2})(?:\D.*)?$/.exec(token))) time = match.slice(1,4).map(Number);
    else if (day === undefined && (match = /^(\d{1,2})(?:\D.*)?$/.exec(token))) day = Number(match[1]);
    else if (month === undefined && months.includes(token.slice(0,3).toLowerCase())) month = months.indexOf(token.slice(0,3).toLowerCase());
    else if (year === undefined && (match = /^(\d{2,4})(?:\D.*)?$/.exec(token))) year = Number(match[1]);
  }
  if (year >= 70 && year <= 99) year += 1900;
  else if (year >= 0 && year <= 69) year += 2000;
  if (!time || day === undefined || month === undefined || year === undefined || year < 1601
    || day < 1 || day > 31 || time[0] > 23 || time[1] > 59 || time[2] > 59) return null;
  const date = new Date(Date.UTC(year, month, day, ...time));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return Math.max(0, date.getTime() / 1000);
}

function parseResponseCookie(value, target, now) {
  if (/[\x00-\x08\x0A-\x1F\x7F]/.test(value)) return null;
  const [pair, ...attributes] = value.split(';');
  const equals = pair.indexOf('=');
  if (equals < 1) return null;
  const defaultPath = target.pathname.slice(0, target.pathname.lastIndexOf('/')) || '/';
  const input = { name:pair.slice(0,equals).trim(), value:pair.slice(equals+1).trim(),
    domain:hostname(target), hostOnly:true, path:defaultPath, secure:false, httpOnly:false };
  let expires; let maxAge; let domainAttribute = false; let rootPathAttribute = false;
  for (const attribute of attributes) {
    const equals = attribute.indexOf('=');
    const name = (equals < 0 ? attribute : attribute.slice(0,equals)).trim().toLowerCase();
    const value = equals < 0 ? '' : attribute.slice(equals+1).trim();
    if (name === 'domain' && value) {
      // A response cannot plant cookies on a sibling or unrelated host.
      if (value.endsWith('.')) return null;
      input.domain = value; input.hostOnly = false; domainAttribute = true;
    } else if (name === 'path') {
      input.path = value.startsWith('/') ? value : defaultPath;
      rootPathAttribute = value === '/';
    } else if (name === 'secure') input.secure = true;
    else if (name === 'httponly') input.httpOnly = true;
    else if (name === 'expires') { const date = cookieDate(value); if (date !== null) expires = date; }
    else if (name === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
    else if (name === 'samesite' && /^(strict|lax|none)$/i.test(value)) input.sameSite = value;
    else if (name === 'partitioned') return null;
  }
  if (input.secure && target.protocol !== 'https:') return null;
  if (input.name.startsWith('__Host-') && (domainAttribute || !rootPathAttribute)) return null;
  // A valid Max-Age always wins, regardless of the attribute order.
  input.expires = maxAge !== undefined ? maxAge <= 0 ? 0 : Math.min(MAX_EXPIRES, now + maxAge) : expires ?? -1;
  if (input.expires !== -1 && input.expires <= now) {
    // Deletion placeholders need not be valid active values. Check the original
    // size and controls before discarding the value, then validate the identity
    // and all other attributes through the same normalization as active cookies.
    if (input.name.length + input.value.length > 4096 || /[\x00-\x1F\x7F-\x9F]/.test(input.value)) return null;
    input.value = '';
  }
  try {
    const cookie = normalizeCookie(input, 0, 'Set-Cookie');
    // Keep the full relative lifetime, even between whole epoch seconds.
    if (maxAge > 0) cookie.expires = input.expires;
    return domainMatches(hostname(target), cookie.domain) ? cookie : null;
  } catch (error) {
    // Ignore malformed remote cookies without exposing values in diagnostics.
    if (error instanceof FetcharyValidationError) return null;
    throw error;
  }
}

function createCookieJar(cookies, requestedUrl, source = 'cookieFile') {
  const root = hostname(requestedUrl);
  const allows = url => { const host = hostname(url); return host === root || host.endsWith(`.${root}`); };
  // Only load credentials belonging to the requested hostname's tree. Parent
  // domain cookies may match it; unrelated exported sessions stay out entirely.
  const relevant = cookies.filter(cookie => cookie.expires === null || cookie.expires > Date.now() / 1000).filter(cookie =>
    cookie.domain === root || cookie.domain.endsWith(`.${root}`) || !cookie.hostOnly && root.endsWith(`.${cookie.domain}`));
  if (!relevant.length) fail(`${source} contains no unexpired cookies for the requested host`);
  // This private store is the sole source of truth for the capture. In
  // particular, a deleted cookie must never fall back to the imported snapshot.
  const stored = new Map(relevant.map(cookie => [cookieKey(cookie), { ...cookie }]));
  function activeCookies(now = Date.now() / 1000) {
    for (const [key, cookie] of stored) if (cookie.expires !== null && cookie.expires <= now) stored.delete(key);
    return [...stored.values()];
  }
  return {
    allows,
    storeFromResponse(url, headers) {
      if (!allows(url)) return;
      const target = new URL(url); const now = Date.now() / 1000;
      activeCookies(now);
      for (const value of responseCookies(headers)) {
        const cookie = parseResponseCookie(value, target, now);
        if (!cookie) continue;
        // An HTTP downgrade must not overwrite/delete a Secure credential.
        if (target.protocol !== 'https:' && [...stored.values()].some(existing => existing.secure && existing.name === cookie.name
          && (domainMatches(cookie.domain, existing.domain) || domainMatches(existing.domain, cookie.domain))
          && pathMatches(cookie.path, existing.path))) continue;
        const key = cookieKey(cookie);
        if (cookie.expires !== null && cookie.expires <= now) stored.delete(key);
        else if (stored.has(key) || stored.size < MAX_COOKIES) stored.set(key, cookie);
      }
    },
    header(url) {
      if (!allows(url)) return '';
      const target = new URL(url); const host = hostname(target);
      return activeCookies().filter(cookie => (!cookie.secure || target.protocol === 'https:')
        && (host === cookie.domain || !cookie.hostOnly && domainMatches(host, cookie.domain))
        && pathMatches(target.pathname, cookie.path))
        .sort((a,b) => b.path.length - a.path.length).map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
    },
    browserCookies() {
      return activeCookies().map(cookie => ({
        name:cookie.name, value:cookie.value, domain:cookie.hostOnly ? cookie.domain : `.${cookie.domain}`,
        path:cookie.path, secure:cookie.secure, httpOnly:cookie.httpOnly,
        ...(cookie.expires === null ? {} : { expires:cookie.expires }), ...(cookie.sameSite ? {sameSite:cookie.sameSite} : {}),
      }));
    },
  };
}

async function loadCookieJar(file, url, signal) {
  let handle;
  try {
    signal?.throwIfAborted();
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) fail('cookieFile must be a regular file');
    if (stat.size > MAX_FILE_BYTES) fail('cookieFile exceeds 1 MiB');
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1); let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const {bytesRead} = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    signal?.throwIfAborted();
    if (length > MAX_FILE_BYTES) fail('cookieFile exceeds 1 MiB');
    return createCookieJar(parseCookieFile(buffer.toString('utf8',0,length)), url);
  } catch (error) {
    if (signal?.aborted) throw new FetcharyFetchError('extraction aborted', {cause:signal.reason});
    if (error instanceof FetcharyValidationError) throw error;
    // Native errors and JSON parse errors can include paths or cookie values.
    throw new FetcharyValidationError('could not read cookieFile', {code:error.code});
  } finally { await handle?.close().catch(() => {}); }
}

module.exports = { parseCookieFile, normalizeCookies, createCookieJar, loadCookieJar };
