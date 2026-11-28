'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { profileId, validateProfile, record, fail } = require('./validation');
const { builtInById } = require('./presets');

const MAX_PROFILES = 256;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
function profileDirectory(options = {}) {
  const directory = options.profileDir ?? process.env.FETCHARY_PROFILES_DIR ?? path.join(os.homedir(), '.fetchary', 'profiles');
  if (typeof directory !== 'string' || !directory.trim() || directory.length > 4096 || /[\x00-\x1f\x7f]/.test(directory)) fail('profileDir must be a non-empty directory path');
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) fail('signal must be an AbortSignal');
  return path.resolve(directory);
}
async function ensureDirectory(options) {
  options.signal?.throwIfAborted();
  const directory = profileDirectory(options);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(directory)).isDirectory()) fail('profile directory must be a regular directory');
  return directory;
}
async function readJson(file, { missing, corrupt, maxBytes = MAX_FILE_BYTES, signal } = {}) {
  let handle;
  try {
    signal?.throwIfAborted();
    // Windows does not provide O_NOFOLLOW. Reject links explicitly before
    // opening, then check the opened descriptor as well on every platform.
    if (!(await fs.lstat(file)).isFile()) fail('profile storage must use regular files');
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW || 0));
    const stat = await handle.stat();
    if (!stat.isFile()) fail('profile storage must use regular files');
    if (stat.size > maxBytes) {
      if (corrupt !== undefined) return structuredClone(corrupt);
      fail('profile data exceeds its size limit');
    }
    const buffer = Buffer.alloc(maxBytes + 1); let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maxBytes) {
      if (corrupt !== undefined) return structuredClone(corrupt);
      fail('profile data exceeds its size limit');
    }
    try { return JSON.parse(buffer.toString('utf8', 0, length)); }
    catch {
      if (corrupt !== undefined) return structuredClone(corrupt);
      fail('invalid profile JSON; restore a valid profiles.json or import file');
    }
  } catch (error) { if (error.code === 'ENOENT' && missing !== undefined) return structuredClone(missing); throw error; }
  finally { await handle?.close(); }
}
async function atomicJson(file, value, options = {}) {
  const data = JSON.stringify(value, null, 2) + '\n';
  if (Buffer.byteLength(data) > MAX_FILE_BYTES) fail('profile data exceeds its size limit');
  let temporary; let handle;
  try {
    options.signal?.throwIfAborted();
    const stat = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (stat && !stat.isFile()) fail('profile storage must use regular files');
    temporary = path.join(path.dirname(file), `.profile-${randomUUID()}.tmp`);
    handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
    await handle.writeFile(data); await handle.sync(); await handle.close(); handle = null;
    options.signal?.throwIfAborted();
    await fs.rename(temporary, file); temporary = null;
  } finally { await handle?.close().catch(() => {}); if (temporary) await fs.unlink(temporary).catch(() => {}); }
}
function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
async function ownerDead(lock) {
  try {
    const owner = await readJson(path.join(lock, 'owner.json'), { missing: null, corrupt: null, maxBytes: 1024 });
    // Do not steal locks from another host sharing a configuration directory.
    if (owner && owner.host === os.hostname() && Number.isSafeInteger(owner.pid)) return !processAlive(owner.pid);
    const stat = await fs.lstat(lock);
    return !owner && Date.now() - stat.mtimeMs > 5000;
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
async function withDirectoryLock(options, operation) {
  const directory = await ensureDirectory(options);
  const lock = path.join(directory, '.state-lock');
  const recovery = path.join(directory, '.state-recovery');
  const started = Date.now();
  const owner = { pid: process.pid, host: os.hostname(), token: randomUUID() };
  let held = false;
  try {
    while (!held) {
      options.signal?.throwIfAborted();
      if (Date.now() - started > 15_000) fail('profile storage is busy; retry after the other Fetchary command finishes');
      // A recovery guard serializes stale-lock removal. Normal acquisitions
      // also respect it, so a recovered lock cannot be removed by another waiter.
      const recovering = await fs.lstat(recovery).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (recovering) {
        if (await ownerDead(recovery)) fail(`interrupted profile lock recovery; remove ${recovery} after confirming no Fetchary profile command is running`);
        await delay(15, undefined, { signal: options.signal }); continue;
      }
      try {
        await fs.mkdir(lock, { mode: 0o700 }); held = true;
        await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (held || error.code !== 'EEXIST') throw error;
        if (await ownerDead(lock)) {
          let recoveryHeld = false;
          try {
            await fs.mkdir(recovery, { mode: 0o700 }); recoveryHeld = true;
            await fs.writeFile(path.join(recovery, 'owner.json'), JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
            if (await ownerDead(lock)) await fs.rm(lock, { recursive: true, force: true });
          } catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
          finally { if (recoveryHeld) await fs.rm(recovery, { recursive: true, force: true }); }
        }
        await delay(15, undefined, { signal: options.signal });
      }
    }
    return await operation(directory);
  } finally {
    if (held) {
      // Only the owner releases a live lock.
      const current = await readJson(path.join(lock, 'owner.json'), { missing: null, corrupt: null, maxBytes: 1024 }).catch(() => null);
      if (!current || current.token === owner.token) await fs.rm(lock, { recursive: true, force: true });
    }
  }
}
function profileData(input) {
  let values;
  if (Array.isArray(input)) values = input;
  else {
    record(input, 'profile import');
    if (input.version !== 1 || !Array.isArray(input.profiles) || Object.keys(input).some(key => !['version', 'profiles'].includes(key))) fail('profile import must be an array or {version: 1, profiles: [...]}');
    values = input.profiles;
  }
  if (values.length > MAX_PROFILES) fail(`at most ${MAX_PROFILES} custom profiles are supported`);
  const ids = new Set();
  return values.map(value => {
    // Export files intentionally omit derived builtIn metadata.
    const profile = validateProfile(value);
    if (builtInById.has(profile.id)) fail(`built-in profile ${profile.id} cannot be overwritten`);
    if (ids.has(profile.id)) fail(`duplicate profile ID: ${profile.id}`);
    ids.add(profile.id); return profile;
  });
}
const serializable = profile => Object.fromEntries(Object.entries(profile).filter(([key]) => key !== 'builtIn'));
async function readCustomProfiles(options = {}) {
  const directory = profileDirectory(options);
  const stat = await fs.lstat(directory).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!stat) return [];
  if (!stat.isDirectory()) fail('profile directory must be a regular directory');
  return profileData(await readJson(path.join(directory, 'profiles.json'), { missing: { version: 1, profiles: [] }, signal: options.signal }));
}
async function writeCustomProfiles(directory, profiles, options) {
  if (profiles.length > MAX_PROFILES) fail(`at most ${MAX_PROFILES} custom profiles are supported`);
  await atomicJson(path.join(directory, 'profiles.json'), { version: 1, profiles: profiles.map(serializable) }, options);
}
async function createProfile(input, options = {}) {
  const profile = profileData([input])[0];
  return withDirectoryLock(options, async directory => {
    const profiles = await readCustomProfiles(options);
    if (profiles.some(existing => existing.id === profile.id)) fail(`profile ${profile.id} already exists; use updateProfile or profiles edit`);
    await writeCustomProfiles(directory, [...profiles, profile], options); return structuredClone(profile);
  });
}
async function updateProfile(id, patch, options = {}) {
  profileId(id); record(patch, 'profile update');
  if (builtInById.has(id)) fail(`built-in profile ${id} cannot be edited`);
  if (patch.id !== undefined && patch.id !== id) fail('profile IDs cannot be changed; create a new profile instead');
  return withDirectoryLock(options, async directory => {
    const profiles = await readCustomProfiles(options); const index = profiles.findIndex(profile => profile.id === id);
    if (index < 0) fail(`unknown profile ${id}; run fetchary profiles list`);
    const profile = validateProfile({ ...serializable(profiles[index]), ...patch, id });
    profiles[index] = profile; await writeCustomProfiles(directory, profiles, options); return structuredClone(profile);
  });
}
async function deleteProfile(id, options = {}) {
  profileId(id);
  if (builtInById.has(id)) fail(`built-in profile ${id} cannot be deleted`);
  return withDirectoryLock(options, async directory => {
    const profiles = await readCustomProfiles(options);
    if (!profiles.some(profile => profile.id === id)) fail(`unknown profile ${id}; run fetchary profiles list`);
    await writeCustomProfiles(directory, profiles.filter(profile => profile.id !== id), options); return { id, removed: true };
  });
}
async function importProfiles(input, options = {}) {
  const imported = profileData(input);
  return withDirectoryLock(options, async directory => {
    const existing = await readCustomProfiles(options);
    for (const profile of imported) if (existing.some(value => value.id === profile.id)) fail(`profile ${profile.id} already exists; import uses new IDs only`);
    await writeCustomProfiles(directory, [...existing, ...imported], options); return structuredClone(imported);
  });
}
async function exportProfiles(options = {}) { return { version: 1, profiles: (await readCustomProfiles(options)).map(serializable) }; }
module.exports = { profileDirectory, readJson, atomicJson, withDirectoryLock, readCustomProfiles, createProfile, updateProfile, deleteProfile, importProfiles, exportProfiles };
