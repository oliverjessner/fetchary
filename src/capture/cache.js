'use strict';

const { FetcharyValidationError } = require('../errors');

const DEFAULT_CACHE_TTL_MS = 45_000;
const DEFAULT_MAX_ENTRIES = 100;
const DEFAULT_MAX_CACHE_BYTES = 50 * 1024 * 1024;

function validateCacheTtl(value = DEFAULT_CACHE_TTL_MS) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new FetcharyValidationError('cacheTtlMs must be a finite, non-negative number');
  }
  return value;
}

function cloneCapture(page) {
  return { ...page, rawBody: Buffer.from(page.rawBody), dismissedOverlays: [...page.dismissedOverlays],
    ...(page.diagnostics ? { diagnostics: structuredClone(page.diagnostics) } : {}),
    ...(page.priceVisibility ? { priceVisibility: structuredClone(page.priceVisibility) } : {}),
    ...(page.postResponses ? { postResponses: structuredClone(page.postResponses) } : {}),
    ...(page.profile ? { profile: structuredClone(page.profile) } : {}),
    ...(page.consent ? { consent: { ...page.consent } } : {}) };
}

// No timers: both age checks and LRU eviction happen only during cache use.
// The clock is injectable internally so expiration tests need no real waiting.
function createCaptureCache({ maxEntries = DEFAULT_MAX_ENTRIES, maxCacheBytes = DEFAULT_MAX_CACHE_BYTES, now = Date.now } = {}) {
  for (const [name, value] of Object.entries({ maxEntries, maxCacheBytes })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new FetcharyValidationError(`${name} must be a non-negative safe integer`);
  }
  const entries = new Map();
  const pending = new Map();
  const flights = new Map();
  let bytes = 0;
  const counters = { hits: 0, misses: 0, deduplicated: 0, loads: 0, failures: 0, evictions: 0, expired: 0, bypasses: 0 };

  function remove(key) {
    bytes -= entries.get(key).bytes;
    entries.delete(key);
  }

  function prune(time, ttlMs) {
    // No entry owns a TTL: every caller applies its effective TTL to age.
    for (const [key, entry] of entries) if (time - entry.completedAt >= ttlMs) { remove(key); counters.expired++; }
  }

  const cache = {
    stats() { return { ...counters, entries: entries.size, bytes, pending: pending.size, maxEntries, maxCacheBytes }; },
    clear() {
      entries.clear();
      bytes = 0;
      // Detach active work without cancelling it. Pre-clear captures cannot
      // repopulate the cache or delete newer work for the same key.
      pending.clear();
      flights.clear();
    },
    // LinkedIn subscribers may have different cancellation signals. A cancelled
    // subscriber detaches; the transport is aborted only when nobody needs it.
    async captureShared(key, ttlMs, load, signal, wait) {
      signal?.throwIfAborted();
      let flight = flights.get(key);
      if (!flight) {
        const controller = new AbortController();
        flight = { controller, subscribers: 0, settled: false };
        flight.promise = Promise.resolve().then(() => {
          controller.signal.throwIfAborted();
          return cache.capture(key, ttlMs, async () => {
            const page = await load(controller.signal);
            controller.signal.throwIfAborted();
            return page;
          });
        }).finally(() => { flight.settled = true; if (flights.get(key) === flight) flights.delete(key); });
        flights.set(key, flight);
      } else counters.deduplicated++;
      const joined = flight.subscribers > 0;
      flight.subscribers++;
      let abort;
      try {
        const cancelled = signal && new Promise((resolve, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
        });
        const pending = signal ? Promise.race([flight.promise, cancelled]) : flight.promise;
        const page = await (joined && wait ? wait(pending, { state: 'waiting', reason: 'shared_capture', retryAt: null }) : pending);
        return { ...cloneCapture(page), cache: { ...page.cache, ...(joined ? { deduplicated: true } : {}) } };
      } finally {
        signal?.removeEventListener('abort', abort);
        if (--flight.subscribers === 0 && !flight.settled && flights.get(key) === flight) {
          flights.delete(key); pending.delete(key); flight.controller.abort();
        }
      }
    },
    async capture(key, ttlMs, load) {
      validateCacheTtl(ttlMs);
      if (ttlMs === 0) {
        counters.bypasses++; counters.loads++;
        try { return { ...await load(), cache: { hit: false, ageMs: 0, ttlMs } }; }
        catch (error) { counters.failures++; throw error; }
      }
      const time = now();
      prune(time, ttlMs);
      const entry = entries.get(key);
      if (entry) {
        counters.hits++;
        entries.delete(key);
        entries.set(key, entry);
        return { ...cloneCapture(entry.page), cache: { hit: true, ageMs: Math.max(0, time - entry.completedAt), ttlMs } };
      }

      let promise = pending.get(key);
      counters.misses++;
      if (!promise) {
        counters.loads++;
        promise = Promise.resolve().then(load).then(page => {
          const completedAt = now();
          const snapshot = cloneCapture(page);
          if (page.cacheable !== false && pending.get(key) === promise) {
            const { rawBody, renderedHtml, ...metadata } = snapshot;
            const size = rawBody.length + (renderedHtml?.length || 0) * 2
              + JSON.stringify(metadata).length * 2 + key.length * 2;
            prune(completedAt, ttlMs);
            if (maxEntries > 0 && size <= maxCacheBytes) {
              while (entries.size >= maxEntries || bytes + size > maxCacheBytes) { remove(entries.keys().next().value); counters.evictions++; }
              entries.set(key, { page: snapshot, completedAt, bytes: size });
              bytes += size;
            }
          }
          return snapshot;
        }).catch(error => { counters.failures++; throw error; }).finally(() => {
          if (pending.get(key) === promise) pending.delete(key);
        });
        pending.set(key, promise);
      } else counters.deduplicated++;
      // In-flight joiners are misses too: no completed cached capture existed.
      return { ...cloneCapture(await promise), cache: { hit: false, ageMs: 0, ttlMs } };
    },
  };
  return cache;
}

module.exports = { createCaptureCache, validateCacheTtl, DEFAULT_CACHE_TTL_MS };
