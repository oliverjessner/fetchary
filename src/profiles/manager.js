'use strict';

const { builtInProfiles, builtInById, DEFAULT_PROFILE_IDS } = require('./presets');
const { validateProfile, validateProfileOptions, authenticated, deepFreeze, profileId, fail } = require('./validation');
const storage = require('./storage');
const { MAX_POOLS, poolKey, reservePersistent, resetRotation, randomIndex } = require('./rotation');
const profileManagerOption = Symbol('fetchary profile manager');

async function listProfiles(options = {}) {
  storage.profileDirectory(options);
  options.signal?.throwIfAborted();
  return [...builtInProfiles, ...await storage.readCustomProfiles(options)].map(profile => deepFreeze(structuredClone(profile)));
}
async function getProfile(id, options = {}) {
  profileId(id); storage.profileDirectory(options); options.signal?.throwIfAborted();
  const profile = builtInById.get(id) || (await storage.readCustomProfiles(options)).find(profile => profile.id === id);
  if (!profile) fail(`unknown request profile ${id}; run fetchary profiles list`);
  return deepFreeze(structuredClone(profile));
}
function createProfileManager({ persistent = false, profileDir, random } = {}) {
  if (typeof persistent !== 'boolean') fail('persistent profile rotation must be a boolean');
  if (random !== undefined && typeof random !== 'function') fail('profile random must be a function');
  storage.profileDirectory({ profileDir });
  const positions = new Map();
  return {
    async resolve(options = {}) {
      const configured = validateProfileOptions(options);
      options.signal?.throwIfAborted();
      const storageOptions = { profileDir: options.profileDir ?? profileDir, signal: options.signal };
      if (configured.profile !== undefined) {
        const resolvedProfile = typeof configured.profile === 'string'
          ? await getProfile(configured.profile, storageOptions) : builtInById.get(configured.profile.id) ?? deepFreeze(validateProfile(configured.profile));
        return { resolvedProfile, profileRotation: 'off' };
      }
      const strategy = authenticated(options) ? 'off' : configured.profileRotation ?? 'round-robin';
      const ids = configured.profiles ?? (strategy === 'off' ? ['fetchary-native'] : DEFAULT_PROFILE_IDS);
      // Validate every pool entry before reserving a slot or starting I/O for
      // extraction. A miss must not silently shrink or advance the pool.
      let custom;
      const profiles = [];
      for (const id of ids) {
        let profile = builtInById.get(id);
        if (!profile) {
          custom ??= await storage.readCustomProfiles(storageOptions);
          profile = custom.find(candidate => candidate.id === id);
        }
        if (!profile) fail(`unknown request profile ${id}; run fetchary profiles list`);
        profiles.push(profile);
      }
      options.signal?.throwIfAborted();
      let index = 0;
      if (strategy === 'random') index = randomIndex(ids.length, random);
      else if (strategy === 'round-robin') {
        if (persistent) index = await reservePersistent(ids, storageOptions);
        else {
          const key = poolKey(ids); index = (positions.get(key) ?? 0) % ids.length;
          positions.delete(key); positions.set(key, (index + 1) % ids.length);
          if (positions.size > MAX_POOLS) positions.delete(positions.keys().next().value);
        }
      }
      return { resolvedProfile: deepFreeze(structuredClone(profiles[index])), profileRotation: strategy };
    },
    async resetRotation(options = {}) { positions.clear(); return persistent ? resetRotation({ profileDir, ...options }) : { reset: true }; },
  };
}
const sharedProfileManager = createProfileManager();
module.exports = { listProfiles, getProfile, createProfileManager, sharedProfileManager, profileManagerOption };
