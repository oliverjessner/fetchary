'use strict';

const path = require('node:path');
const { createHash, randomInt } = require('node:crypto');
const { readJson, atomicJson, withDirectoryLock } = require('./storage');
const MAX_POOLS = 128;
const poolKey = ids => createHash('sha256').update(JSON.stringify(ids)).digest('hex');
function validState(value) {
  if (!value || typeof value !== 'object' || value.version !== 1 || !value.pools || typeof value.pools !== 'object' || Array.isArray(value.pools)) return { version: 1, pools: {} };
  const pools = {};
  for (const [key, entry] of Object.entries(value.pools)) {
    if (!/^[a-f0-9]{64}$/.test(key) || !entry || !Number.isSafeInteger(entry.next) || entry.next < 0 || !Number.isFinite(entry.usedAt)) continue;
    pools[key] = { next: entry.next, usedAt: entry.usedAt };
  }
  const bounded = Object.entries(pools).sort(([, a], [, b]) => b.usedAt - a.usedAt).slice(0, MAX_POOLS);
  return { version: 1, pools: Object.fromEntries(bounded) };
}
async function reservePersistent(ids, options = {}) {
  return withDirectoryLock(options, async directory => {
    const file = path.join(directory, 'rotation-state.json');
    const state = validState(await readJson(file, { missing: { version: 1, pools: {} }, corrupt: { version: 1, pools: {} }, maxBytes: 128 * 1024, signal: options.signal }));
    const key = poolKey(ids); const index = (state.pools[key]?.next ?? 0) % ids.length;
    delete state.pools[key];
    const entries = Object.entries(state.pools).sort(([, a], [, b]) => b.usedAt - a.usedAt).slice(0, MAX_POOLS - 1);
    state.pools = { ...Object.fromEntries(entries), [key]: { next: (index + 1) % ids.length, usedAt: Date.now() } };
    await atomicJson(file, state, options); return index;
  });
}
async function resetRotation(options = {}) {
  return withDirectoryLock(options, async directory => {
    await atomicJson(path.join(directory, 'rotation-state.json'), { version: 1, pools: {} }, options); return { reset: true };
  });
}
function randomIndex(length, random) {
  if (!random) return randomInt(length);
  const value = random();
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError('profile random function must return a number in [0, 1)');
  return Math.floor(value * length);
}
module.exports = { MAX_POOLS, poolKey, reservePersistent, resetRotation, randomIndex };
