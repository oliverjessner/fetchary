'use strict';

const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const { createLinkedInState } = require('./linkedin-state');
const { FetcharyFetchError, FetcharyValidationError } = require('../errors');
const { retryAfterMs, classifyLinkedInResponse, isLinkedInUrl, issue } = require('./linkedin-response');

const operationKey = Symbol('LinkedIn operation');
const waitKey = Symbol('LinkedIn job wait');
const DEFAULTS = Object.freeze({ concurrency: 1, minIntervalMs: 1000, requestsPerWindow: 30, windowMs: 60000,
  maxAttempts: 3, maxRequests: 100, maxElapsedMs: 120000, backoffBaseMs: 5000, backoffCapMs: 60000,
  circuitThreshold: 2, circuitPauseMs: 60000 });
const STATES = new Set(['rate_limited', 'transient_error', 'network_error', 'login_required', 'permission_denied',
  'challenge', 'access_denied', 'not_found', 'unknown_response', 'request_budget', 'deadline_exceeded', 'retry_budget', 'extraction_failed']);

function safeLinkedInState(value) {
  try {
  if (!value || !STATES.has(value.state)) return undefined;
  const safe = issue(value.state, Number.isInteger(value.status) && (value.status >= 100 && value.status <= 599 || value.status === 999) ? value.status : undefined);
  for (const key of ['retryAt', 'attempts', 'requests', 'retries', 'waitMs', 'durationMs']) {
    if (Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= 8.64e15) safe[key] = value[key];
  }
  if (typeof value.final === 'boolean') safe.final = value.final;
  if (typeof value.retryable === 'boolean' && safe.retryable) safe.retryable = value.retryable;
  for (const key of ['responses', 'failureClasses']) {
    if (!value[key] || typeof value[key] !== 'object') continue;
    safe[key] = {};
    for (const [label, count] of Object.entries(value[key]).slice(0, 100)) {
      if ((key === 'responses' ? /^(?:[1-5]\d\d|999)$/.test(label) : STATES.has(label)) && Number.isSafeInteger(count) && count >= 0) safe[key][label] = count;
    }
  }
  return safe;
  } catch { return undefined; }
}

function linkedInError(state, context) {
  const data = { ...state, ...context?.diagnostics(), final: true };
  return new FetcharyFetchError(`LinkedIn ${data.state}; ${data.nextAction}`, {
    ...(data.status == null ? {} : { status: data.status }), linkedin: data,
  });
}

// One process-wide web lane, deliberately independent of URL, transport, profile
// or extractor instance. Fetchary jobs are in-memory and have no worker process
// or persistent-job backend. No API daily-reset rule is inferred for web traffic.
function createLinkedInCoordinator({ now = Date.now, sleep = (ms, signal) => delay(ms, undefined, { signal }), random = Math.random } = {}) {
  let policy = { ...DEFAULTS };
  let active = 0; let lastStart = -Infinity; let cooldownUntil = 0; let restrictions = 0; let probe = false;
  let cooling = false;
  let stateDir; let persistent;
  const starts = []; const queue = [];
  const counters = { requests: 0, retries: 0, waits: 0, waitMs: 0, failures: {}, extractions: 0, extractionFailures: 0, cacheHits: 0 };
  const changed = new Set();
  function wake() { for (const listener of [...changed]) listener(); }
  function configure(updates) {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new FetcharyValidationError('LinkedIn policy must be an object');
    const next = { ...policy };
    for (const [key, value] of Object.entries(updates)) {
      if (key === 'stateDir') {
        if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) throw new FetcharyValidationError('LinkedIn stateDir must be a non-empty path');
        if (stateDir && stateDir !== path.resolve(value)) throw new FetcharyValidationError('LinkedIn stateDir cannot change during a process');
        continue;
      }
      if (!Object.hasOwn(DEFAULTS, key) || !Number.isSafeInteger(value) || value < (['minIntervalMs', 'backoffBaseMs'].includes(key) ? 0 : 1)
        || value > 2147483647) throw new FetcharyValidationError(`invalid LinkedIn policy option: ${key}`);
      next[key] = value;
    }
    if (next.concurrency > 16 || next.maxAttempts > 10 || next.requestsPerWindow > 10000 || next.backoffCapMs < next.backoffBaseMs) throw new FetcharyValidationError('invalid LinkedIn policy limits');
    if (updates.stateDir) { stateDir = path.resolve(updates.stateDir); persistent ||= createLinkedInState(stateDir); }
    policy = next; wake();
    return { ...policy };
  }
  function backoff(attempt) {
    const ceiling = Math.min(policy.backoffCapMs, policy.backoffBaseMs * 2 ** Math.min(30, Math.max(0, attempt - 1)));
    // Equal jitter avoids a zero-delay retry wave, while remaining capped.
    return Math.ceil(ceiling * (0.5 + Math.min(1, Math.max(0, random())) * 0.5));
  }
  function restrict(state, headers, attempt = 1) {
    counters.failures[state.state] = (counters.failures[state.state] || 0) + 1;
    if (!['rate_limited', 'transient_error', 'network_error', 'access_denied', 'challenge'].includes(state.state)) return { ...state };
    if (!['transient_error', 'network_error'].includes(state.state)) restrictions++;
    const server = retryAfterMs(new Headers(headers).get('retry-after'), now());
    const pause = Math.max(server ?? backoff(attempt), restrictions >= policy.circuitThreshold
      || ['access_denied', 'challenge'].includes(state.state) ? policy.circuitPauseMs : 0);
    cooldownUntil = Math.max(cooldownUntil, now() + pause);
    cooling = true; probe = false;
    wake();
    return { ...state, retryAt: cooldownUntil };
  }
  async function wait(ms, signal, context, reason) {
    signal?.throwIfAborted();
    const began = now();
    counters.waits++;
    let notify;
    const notification = new Promise(resolve => { notify = resolve; changed.add(resolve); });
    const timer = new AbortController();
    const combined = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal;
    const pending = Promise.race([sleep(Math.min(ms, 2147483647), combined), notification]);
    try {
      await (context.wait ? context.wait(pending, { state: 'waiting', reason, retryAt: reason === 'concurrency' ? null : now() + ms }) : pending);
      signal?.throwIfAborted();
    } finally { changed.delete(notify); timer.abort(); const elapsed = Math.max(0, now() - began); counters.waitMs += elapsed; context.waitMs += elapsed; }
  }
  async function acquire(context, signal) {
    const ticket = {};
    queue.push(ticket);
    try {
      while (true) {
        signal?.throwIfAborted();
        const time = now();
        if (time >= context.deadline) throw linkedInError(issue('deadline_exceeded'), context);
        while (starts.length && starts[0] <= time - policy.windowMs) starts.shift();
        const readyAt = Math.max(cooldownUntil, lastStart + policy.minIntervalMs,
          starts.length >= policy.requestsPerWindow ? starts[starts.length - policy.requestsPerWindow] + policy.windowMs : 0);
        if (readyAt >= context.deadline) {
          throw linkedInError({ ...issue(cooldownUntil > time ? 'rate_limited' : 'deadline_exceeded'), retryAt: readyAt }, context);
        }
        if (queue[0] === ticket && active < (cooling ? 1 : policy.concurrency) && !probe && time >= readyAt) {
          if (context.requests >= context.policy.maxRequests) throw linkedInError(issue('request_budget'), context);
          let token;
          if (persistent) {
            const reservation = await persistent.reserve(policy, context.deadline, time, signal);
            cooldownUntil = Math.max(cooldownUntil, reservation.cooldownUntil);
            cooling ||= reservation.cooling;
            if (!reservation.token) {
              if (reservation.retryAt >= context.deadline) throw linkedInError({ ...issue(cooling ? 'rate_limited' : 'deadline_exceeded'), retryAt: reservation.retryAt }, context);
              await wait(Math.min(reservation.retryAt - time, context.deadline - time), signal, context, cooling ? 'cooldown' : 'concurrency');
              continue;
            }
            token = reservation.token;
            if (signal?.aborted) { await persistent.release(token, true); signal.throwIfAborted(); }
          }
          queue.shift(); active++; lastStart = time; starts.push(time);
          context.requests++; counters.requests++;
          const controlledProbe = cooling;
          if (controlledProbe) probe = true;
          let finished = false;
          wake();
          return {
            async finish(failed = false) {
              if (finished) return;
              finished = true;
              try { await context.persistence; if (token) await persistent.release(token, failed); }
              finally {
                active--;
                if (controlledProbe) { probe = false; if (!failed) { cooling = false; restrictions = 0; cooldownUntil = 0; } }
                wake();
              }
            },
          };
        }
        await wait(Math.max(1, Math.min(context.deadline - time, readyAt > time ? readyAt - time : 1000)), signal, context,
          cooldownUntil > time ? 'cooldown' : queue[0] !== ticket || active ? 'concurrency' : 'request_interval');
      }
    } finally { const index = queue.indexOf(ticket); if (index >= 0) queue.splice(index, 1); wake(); }
  }
  function createOperation(options = {}) {
    const started = now();
    const context = {
      policy: { ...policy }, deadline: started + policy.maxElapsedMs, requests: 0, attempts: 1, retries: 0, waitMs: 0,
      responses: {}, failureClasses: {},
      persistence: Promise.resolve(),
      wait: options[waitKey],
      diagnostics() { return { requests: context.requests, attempts: context.attempts, retries: context.retries,
        waitMs: context.waitMs, durationMs: Math.max(0, now() - started), responses: { ...context.responses },
        failureClasses: { ...context.failureClasses } }; },
      signal(signal) { const remaining = context.deadline - now();
        if (remaining <= 0) throw linkedInError(issue('deadline_exceeded'), context);
        const deadline = AbortSignal.timeout(Math.ceil(remaining));
        return signal ? AbortSignal.any([signal, deadline]) : deadline;
      },
      acquire: signal => acquire(context, signal),
      response(response) {
        context.responses[response.status] = (context.responses[response.status] || 0) + 1;
        const state = classifyLinkedInResponse(response);
        return state ? context.access(state, response.headers) : null;
      },
      access(state, headers = {}) {
        context.failureClasses[state.state] = (context.failureClasses[state.state] || 0) + 1;
        const restricted = restrict(state, headers, context.attempts);
        const error = linkedInError(restricted, context);
        if (persistent && restricted.retryAt) {
          context.persistence = context.persistence.then(() => persistent.restrict(restricted.retryAt, now(), policy.circuitThreshold, policy.circuitPauseMs,
            !['transient_error', 'network_error'].includes(state.state)))
            .then(until => { cooldownUntil = Math.max(cooldownUntil, until); error.linkedin.retryAt = until; });
          context.persistence.catch(() => {});
        }
        return error;
      },
      fallback() {
        // Analysis sections share one memoized browser transition. They must
        // not each spend another attempt when requesting that same capture.
        if (context.usedFallback) return;
        if (context.attempts >= context.policy.maxAttempts) throw linkedInError(issue('retry_budget'), context);
        context.attempts++; context.usedFallback = true;
      },
      async retry(operation, signal) {
        while (true) {
          signal?.throwIfAborted();
          try { return await operation(); }
          catch (error) {
            if (signal?.aborted || !error.linkedin?.retryable || context.attempts >= context.policy.maxAttempts
              || (error.linkedin.retryAt ?? now()) >= context.deadline) {
              if (error.linkedin) error.linkedin = { ...error.linkedin, ...context.diagnostics(), final: true };
              throw error;
            }
            context.attempts++; context.retries++; counters.retries++;
          }
        }
      },
      async request(url, signal, send) {
        const bounded = context.signal(signal);
        return context.retry(async () => {
          const lease = await acquire(context, bounded);
          let failed = false;
          try {
            const response = await send(bounded);
            const error = context.response({ ...response, document: response.document !== false });
            if (error) throw error;
            return response;
          } catch (error) {
            failed = true;
            if (!error.linkedin && !(error instanceof FetcharyValidationError)) {
              const code = error.code || error.cause?.code;
              const network = ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code)
                || /^(?:request timed out|fetch failed)$/.test(error.message || '');
              if (now() >= context.deadline) error = linkedInError(issue('deadline_exceeded'), context);
              else if (network) {
                const state = { ...issue('network_error'), retryable: ['ECONNRESET', 'EAI_AGAIN', 'ETIMEDOUT'].includes(code) };
                context.failureClasses.network_error = (context.failureClasses.network_error || 0) + 1;
                error = linkedInError(restrict(state, {}, context.attempts), context);
              }
            }
            throw error;
          }
          finally { await lease.finish(failed); }
        }, bounded);
      },
      extraction(state, cached = false) {
        if (cached) counters.cacheHits++;
        if (state === 'extracted') counters.extractions++; else counters.extractionFailures++;
      },
    };
    return context;
  }
  return { configure, createOperation, backoff,
    status() { return { scope: 'linkedin-web', coordination: persistent ? 'file' : 'memory', policy: { ...policy }, active, queued: queue.length,
      state: cooling ? probe ? 'half_open' : 'cooldown' : 'ready', retryAt: cooling ? Math.max(now(), cooldownUntil) : null,
      counters: structuredClone(counters) }; },
  };
}

const sharedLinkedInCoordinator = createLinkedInCoordinator();
function enableLinkedInPersistence() {
  if (sharedLinkedInCoordinator.status().coordination === 'memory') sharedLinkedInCoordinator.configure({
    stateDir: process.env.FETCHARY_LINKEDIN_STATE_DIR || path.join(require('node:os').homedir(), '.fetchary', 'limits'),
  });
}
function accessKey(options) {
  return createHash('sha256').update(JSON.stringify([Object.fromEntries(new Headers(options.headers)),
    options.cookieJar?.browserCookies(), options.headerOrigin, options.scopedHeaderNames])).digest('hex');
}
function ensureLinkedInOperation(options, url) {
  if (!options.linkedinOperation && isLinkedInUrl(url)) options.linkedinOperation = sharedLinkedInCoordinator.createOperation(options);
  return options.linkedinOperation;
}

module.exports = { createLinkedInCoordinator, sharedLinkedInCoordinator, ensureLinkedInOperation, linkedInError,
  operationKey, waitKey, accessKey, safeLinkedInState, enableLinkedInPersistence, DEFAULTS };
