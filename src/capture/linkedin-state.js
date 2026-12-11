'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { withDirectoryLock, readJson, atomicJson } = require('../profiles/storage');
const { FetcharyValidationError } = require('../errors');

// Reuse the CLI profile store's atomic writes and crash-recoverable lock, in a
// separate directory. This file contains counters/leases only, never URLs or
// credentials. Libraries opt in; the CLI enables it for independent commands.
function createLinkedInState(stateDir) {
  async function transaction(signal, update) {
    return withDirectoryLock({ profileDir: stateDir, signal }, async directory => {
      const file = path.join(directory, 'linkedin-web.json');
      const state = await readJson(file, { missing: { version: 1, starts: [], lastStart: 0, cooldownUntil: 0,
        restrictions: 0, cooling: false, probe: null, leases: {} }, signal });
      if (!state || state.version !== 1 || !Array.isArray(state.starts) || state.starts.length > 10000
        || state.starts.some(time => !Number.isSafeInteger(time) || time < 0)
        || ['lastStart', 'cooldownUntil', 'restrictions'].some(key => !Number.isSafeInteger(state[key]) || state[key] < 0)
        || typeof state.cooling !== 'boolean' || !state.leases || typeof state.leases !== 'object' || Array.isArray(state.leases)
        || Object.entries(state.leases).some(([key, value]) => !/^[\da-f-]{36}$/.test(key) || !Number.isSafeInteger(value) || value < 0)) {
        throw new FetcharyValidationError('invalid LinkedIn coordination state; restore the state file before retrying');
      }
      const result = update(state);
      await atomicJson(file, state, { signal });
      return result;
    });
  }
  return {
    reserve(policy, deadline, time, signal) {
      return transaction(signal, state => {
        const networkPolicy = { concurrency: policy.concurrency, minIntervalMs: policy.minIntervalMs,
          requestsPerWindow: policy.requestsPerWindow, windowMs: policy.windowMs };
        // Different processes must agree on their shared lane. A policy can be
        // changed once its previous request window and all leases have drained.
        state.starts = state.starts.filter(start => start > time - Math.max(policy.windowMs, state.policy?.windowMs || 0));
        for (const [token, expires] of Object.entries(state.leases)) if (expires <= time) delete state.leases[token];
        if (state.probe && !state.leases[state.probe]) state.probe = null;
        if (state.policy && JSON.stringify(state.policy) !== JSON.stringify(networkPolicy) && (state.starts.length || Object.keys(state.leases).length)) {
          throw new FetcharyValidationError('LinkedIn processes sharing stateDir must use the same request limits');
        }
        state.policy = networkPolicy;
        const readyAt = Math.max(state.cooldownUntil, state.lastStart + policy.minIntervalMs,
          state.starts.length >= policy.requestsPerWindow ? state.starts[state.starts.length - policy.requestsPerWindow] + policy.windowMs : 0);
        if (Object.keys(state.leases).length >= (state.cooling ? 1 : policy.concurrency) || state.probe || readyAt > time) {
          return { retryAt: Math.max(readyAt, time + 100), cooldownUntil: state.cooldownUntil, cooling: state.cooling };
        }
        const token = randomUUID();
        state.leases[token] = deadline; state.lastStart = time; state.starts.push(time);
        if (state.cooling) state.probe = token;
        return { token, cooldownUntil: state.cooldownUntil, cooling: state.cooling };
      });
    },
    restrict(until, time, threshold, pauseMs, count = true) {
      return transaction(undefined, state => {
        if (count) state.restrictions++;
        state.cooldownUntil = Math.max(state.cooldownUntil, until, state.restrictions >= threshold ? time + pauseMs : 0);
        state.cooling = true; state.probe = null;
        return state.cooldownUntil;
      });
    },
    release(token, failed) {
      return transaction(undefined, state => {
        delete state.leases[token];
        if (state.probe === token) {
          state.probe = null;
          if (!failed) { state.cooling = false; state.cooldownUntil = 0; state.restrictions = 0; }
        }
      });
    },
  };
}

module.exports = { createLinkedInState };
