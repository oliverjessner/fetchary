'use strict';

const { FetcharyValidationError } = require('../errors');
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

// Keep transport functions and AbortSignals usable, while detaching ordinary
// configuration and result data. Symbol-owned cache/profile managers belong to
// the extractor and deliberately retain their identity.
function clone(value, seen, strict) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof AbortSignal) return value;
  if (seen.has(value)) return seen.get(value);
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Headers) return new Headers(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof DataView) return new DataView(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  if (ArrayBuffer.isView(value)) return new value.constructor(value);
  if (value instanceof ArrayBuffer) return value.slice(0);
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    throw new FetcharyValidationError('job data must contain plain objects, arrays or supported native values');
  }
  const copy = Array.isArray(value) ? [] : {};
  seen.set(value, copy);
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length' && Array.isArray(value)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor.enumerable) continue;
    if (!Object.hasOwn(descriptor, 'value')) throw new FetcharyValidationError('job data must not contain accessor properties');
    if (typeof key === 'symbol') { copy[key] = descriptor.value; continue; }
    if (strict && FORBIDDEN.has(key)) throw new FetcharyValidationError('job data contains a forbidden property');
    Object.defineProperty(copy, key, { value: clone(descriptor.value, seen, strict), enumerable: true, writable: true, configurable: true });
  }
  return copy;
}

function snapshot(value) { return clone(value, new Map(), true); }
// Extraction data may legitimately use JSON keys such as constructor. Define
// own properties directly so these values survive without invoking __proto__.
function snapshotData(value) { return clone(value, new Map(), false); }

const SENSITIVE_QUERY = /(?:auth|token|secret|password|passwd|credential|signature|session|api[-_]?key|private[-_]?key|access[-_]?key|client[-_]?key|code|jwt|ticket)/i;
function safeUrl(value) {
  try {
    const url = new URL(value);
    url.username = ''; url.password = ''; url.hash = '';
    for (const name of new Set(url.searchParams.keys())) if (SENSITIVE_QUERY.test(name)) url.searchParams.set(name, '[REDACTED]');
    return url.href;
  } catch { return '[invalid URL]'; }
}

module.exports = { snapshot, snapshotData, safeUrl };
