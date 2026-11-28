'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const profiles = require('../src/profiles');
const { FetcharyValidationError } = require('../src/errors');
const execFileAsync = promisify(execFile);
const expected = [
  ['notebook-1', 1280, 800, 1], ['notebook-2', 1440, 900, 2], ['notebook-3', 1536, 864, 1.25],
  ['desktop-1', 1920, 1080, 1], ['desktop-2', 2560, 1440, 1], ['desktop-3', 3840, 2160, 2],
  ['mobile-1', 390, 844, 3], ['mobile-2', 360, 800, 3], ['mobile-3', 412, 915, 2.625],
  ['tablet-1', 768, 1024, 2], ['tablet-2', 820, 1180, 2], ['tablet-3', 1024, 1366, 2],
];
async function temporary(t) {
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fetchary-profiles-'));
  t.after(() => fs.rm(profileDir, { recursive: true, force: true })); return { profileDir };
}

test('exactly thirteen immutable presets have the specified dimensions and shared locale defaults', async t => {
  const options = await temporary(t); const all = await profiles.listProfiles(options);
  assert.equal(all.length, 13);
  assert.deepEqual(all.map(profile => profile.id), [...expected.map(([id]) => id), 'fetchary-native']);
  for (const [id, width, height, factor] of expected) {
    const profile = await profiles.getProfile(id, options); const touch = /^(mobile|tablet)-/.test(id);
    assert.equal(profile.builtIn, true);
    assert.deepEqual(profile.viewport, { width, height });
    assert.equal(profile.deviceScaleFactor, factor);
    assert.equal(profile.isMobile, touch); assert.equal(profile.hasTouch, touch);
    assert.equal(profile.locale, 'en-US'); assert.equal(profile.acceptLanguage, 'en-US,en;q=0.9');
    assert.equal(profile.timezone, 'UTC'); assert.match(profile.userAgent, /Chrome\/[\d.]+.*Fetchary\/2.0/);
    assert.throws(() => { profile.viewport.width = 1; }, TypeError);
    assert.throws(() => { all.find(value => value.id === id).name = 'changed'; }, TypeError);
    await assert.rejects(profiles.createProfile({ id }, options), FetcharyValidationError);
    await assert.rejects(profiles.updateProfile(id, { name: 'changed' }, options), FetcharyValidationError);
    await assert.rejects(profiles.deleteProfile(id, options), FetcharyValidationError);
  }
  const native = await profiles.getProfile('fetchary-native');
  assert.equal(native.userAgent, 'fetchary/2.0'); assert.equal(native.viewport, undefined);
  const manager = profiles.createProfileManager();
  assert.equal((await manager.resolve({ profile: await profiles.getProfile('mobile-1') })).resolvedProfile.builtIn, true);
  assert.throws(() => profiles.validateProfileOptions({ profile: { ...all[0], viewport: { width: 1, height: 1 } } }), /cannot be changed/);
});

test('round robin completes cycles, advances safely under concurrency, and isolates ordered pools and instances', async () => {
  const manager = profiles.createProfileManager();
  const selected = await Promise.all(Array.from({ length: 39 }, () => manager.resolve()));
  assert.deepEqual(selected.map(value => value.resolvedProfile.id), Array.from({ length: 3 }, () => profiles.DEFAULT_PROFILE_IDS).flat());
  assert.ok(selected.every(value => value.profileRotation === 'round-robin'));
  const pool = ['mobile-1', 'desktop-2'];
  assert.equal((await manager.resolve({ profiles: pool })).resolvedProfile.id, 'mobile-1');
  assert.equal((await manager.resolve({ profiles: [...pool].reverse() })).resolvedProfile.id, 'desktop-2');
  assert.equal((await manager.resolve({ profiles: pool })).resolvedProfile.id, 'desktop-2');
  assert.equal((await profiles.createProfileManager().resolve()).resolvedProfile.id, 'notebook-1');
  assert.deepEqual(pool, ['mobile-1', 'desktop-2']);
});

test('random injection, disabled rotation and explicit fixed profiles have deterministic precedence', async () => {
  let value = 0; const manager = profiles.createProfileManager({ random: () => value });
  const pool = ['mobile-1', 'desktop-1', 'tablet-1'];
  assert.equal((await manager.resolve({ profiles: pool, profileRotation: 'random' })).resolvedProfile.id, 'mobile-1');
  value = 0.999;
  assert.equal((await manager.resolve({ profiles: pool, profileRotation: 'random' })).resolvedProfile.id, 'tablet-1');
  assert.equal((await manager.resolve({ profileRotation: 'off' })).resolvedProfile.id, 'fetchary-native');
  assert.equal((await manager.resolve({ profileRotation: 'off', profiles: pool })).resolvedProfile.id, 'mobile-1');
  assert.equal((await manager.resolve({ profile: 'mobile-2' })).profileRotation, 'off');
  assert.equal((await manager.resolve({ profile: 'mobile-2', profileRotation: 'off' })).resolvedProfile.id, 'mobile-2');
  for (const options of [{ profileRotation: 'sequential' }, { profiles: [] }, { profiles: ['mobile-1', 'mobile-1'] }, { profile: 'mobile-1', profiles: pool }, { profile: 'mobile-1', profileRotation: 'random' }]) {
    await assert.rejects(manager.resolve(options), FetcharyValidationError);
  }
  value = 1;
  await assert.rejects(manager.resolve({ profileRotation: 'random' }), /\[0, 1\)/);
  const nativeRandom = await profiles.createProfileManager().resolve({ profileRotation: 'random' });
  assert.ok(profiles.DEFAULT_PROFILE_IDS.includes(nativeRandom.resolvedProfile.id));
});

test('authenticated operations stay native by default and reject explicitly requested rotation', async () => {
  for (const authentication of [{ session: 'login' }, { cookieFile: '/cookies.json' }, { cookiesFromBrowser: 'chrome' }, { cookieJar: {} }, { authenticated: true }, ...['authorization', 'cookie', 'proxy-authorization'].map(name => ({ headers: { [name]: 'private' } }))]) {
    const manager = profiles.createProfileManager();
    const selected = await manager.resolve(authentication);
    assert.equal(selected.resolvedProfile.id, 'fetchary-native'); assert.equal(selected.profileRotation, 'off');
    assert.equal((await manager.resolve({ ...authentication, profile: 'mobile-1' })).resolvedProfile.id, 'mobile-1');
    for (const rotation of [{ profiles: ['mobile-1'] }, { profileRotation: 'round-robin' }, { profileRotation: 'random' }]) await assert.rejects(manager.resolve({ ...authentication, ...rotation }), /authenticated extraction/);
    assert.equal((await manager.resolve({ ...authentication, profileRotation: 'off' })).resolvedProfile.id, 'fetchary-native');
    assert.equal((await manager.resolve()).resolvedProfile.id, 'notebook-1');
  }
});

test('custom profile storage validates input, supports atomic CRUD/import/export, and snapshots callers', async t => {
  const options = await temporary(t);
  const input = { id: 'personal', locale: 'de-AT', timezone: 'Europe/Vienna', headers: { 'Accept-Language': 'de-AT,de;q=0.9', 'X-Purpose': 'testing' }, viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, colorScheme: 'dark' };
  const original = structuredClone(input);
  const saved = await profiles.createProfile(input, options);
  assert.deepEqual(input, original); assert.equal(saved.builtIn, false);
  assert.equal(saved.name, 'personal'); assert.equal(saved.category, 'custom');
  input.viewport.width = 1;
  assert.equal((await profiles.getProfile('personal', options)).viewport.width, 1920);
  const manager = profiles.createProfileManager(options);
  assert.equal((await manager.resolve({ profile: 'personal' })).resolvedProfile.locale, 'de-AT');
  const updated = await profiles.updateProfile('personal', { colorScheme: 'light' }, options);
  assert.equal(updated.colorScheme, 'light');
  assert.equal((await manager.resolve({ profile: 'personal' })).resolvedProfile.colorScheme, 'light');
  const exported = await profiles.exportProfiles(options);
  assert.equal(exported.version, 1); assert.equal(exported.profiles.length, 1); assert.equal(exported.profiles[0].builtIn, undefined);
  await assert.rejects(profiles.importProfiles(exported, options), /already exists/);
  await assert.rejects(profiles.importProfiles([{ id: 'another' }, { id: 'personal' }], options), /already exists/);
  assert.equal((await profiles.listProfiles(options)).length, 14);
  assert.deepEqual(await profiles.deleteProfile('personal', options), { id: 'personal', removed: true });
  assert.equal((await profiles.importProfiles(exported, options))[0].id, 'personal');
  assert.deepEqual(await profiles.exportProfiles(options), exported);
  await assert.rejects(profiles.updateProfile('personal', { id: 'renamed' }, options), /cannot be changed/);
  await assert.rejects(profiles.deleteProfile('unknown', options), /unknown profile/);
  await assert.rejects(profiles.getProfile('unknown', options), /unknown request profile/);
  const after = await fs.readdir(options.profileDir);
  assert.deepEqual(after, ['profiles.json']);
  const reconfigured = await manager.resolve({ profile: saved }); assert.equal(reconfigured.resolvedProfile.id, 'personal');
});

test('invalid profiles cannot introduce path traversal, prototype pollution, credentials or malformed emulation', async t => {
  const options = await temporary(t);
  const invalid = [
    { id: '../escape' }, { id: '__proto__' }, { id: 'constructor' }, { id: 'has spaces' }, { id: 'UPPER' },
    JSON.parse('{"id":"pollution","__proto__":{"polluted":true}}'), { id: 'invalid', arbitrary: true },
    { id: 'invalid', headers: JSON.parse('{"__proto__":"pollution"}') }, { id: 'invalid', headers: { 'bad\nname': 'value' } },
    ...['Cookie', 'Authorization', 'Proxy-Authorization', 'X-API-Key', 'X-Auth-Token', 'Host', 'Connection', 'Accept-Encoding', 'Sec-CH-UA'].map(name => ({ id: 'invalid', headers: { [name]: 'unsafe' } })),
    { id: 'invalid', headers: { 'X-Test': 'line\r\nbreak' } }, { id: 'invalid', headers: { 'X-Test': 2 } },
    { id: 'invalid', viewport: { width: 0, height: 800 } }, { id: 'invalid', viewport: { width: 800, height: -1 } },
    { id: 'invalid', viewport: { width: 800.5, height: 800 } }, { id: 'invalid', viewport: { width: 800, height: 800, unknown: 1 } },
    { id: 'invalid', deviceScaleFactor: Infinity }, { id: 'invalid', deviceScaleFactor: 0 }, { id: 'invalid', isMobile: 1 },
    { id: 'invalid', hasTouch: 'yes' }, { id: 'invalid', colorScheme: 'sepia' }, { id: 'invalid', reducedMotion: true },
    { id: 'invalid', timezone: 'Not/A_Zone' }, { id: 'invalid', locale: 'not a locale' }, { id: 'invalid', userAgent: 'bad\nua' },
    { id: 'invalid', timezone: '+01:00' }, { id: 'invalid', timezone: '-05' },
    { id: 'invalid', userAgent: 'Fetchary \u{1f512}' }, { id: 'invalid', acceptLanguage: 'en-US,\u{1f512}' },
    { id: 'invalid', category: 'phone' }, { id: 'invalid', builtIn: 'true' },
  ];
  for (const profile of invalid) await assert.rejects(profiles.createProfile(profile, options), FetcharyValidationError);
  assert.equal(Object.prototype.polluted, undefined);
  assert.deepEqual(await fs.readdir(options.profileDir), []);
  await assert.rejects(profiles.importProfiles({ version: 2, profiles: [] }, options), FetcharyValidationError);
  await assert.rejects(profiles.importProfiles([{ id: 'a' }, { id: 'a' }], options), /duplicate/);
  await assert.rejects(profiles.getProfile('notebook-1', { signal: {} }), FetcharyValidationError);
  assert.throws(() => profiles.validateProfileOptions({ profileDir: 'bad\0directory' }), FetcharyValidationError);
  for (const field of ['userAgent', 'acceptLanguage']) {
    assert.throws(() => profiles.validateProfile({ id: 'invalid', [field]: 'secret-\u{1f512}' }), error => error instanceof FetcharyValidationError && !error.message.includes('secret-'));
  }
});

test('profile application preserves explicit UA/header precedence and produces safe metadata and deterministic cache keys', async () => {
  const manager = profiles.createProfileManager();
  const input = { id: 'custom', userAgent: 'Profile Agent', acceptLanguage: 'en-US', headers: { 'X-Mode': 'profile' }, viewport: { width: 600, height: 400 }, locale: 'en-US', colorScheme: 'dark' };
  const resolution = await manager.resolve({ profile: input });
  const settings = profiles.applyProfileOptions({ userAgent: 'fetchary/2.0' }, resolution, { headers: { 'X-Mode': 'caller', 'User-Agent': 'Header Agent' }, userAgent: 'Explicit Agent' });
  assert.equal(settings.userAgent, 'Explicit Agent'); assert.equal(settings.headers['user-agent'], 'Explicit Agent');
  assert.equal(settings.headers['x-mode'], 'caller'); assert.equal(settings.headers['accept-language'], 'en-US');
  assert.equal(profiles.applyProfileOptions({}, resolution, { headers: { 'user-agent': 'Header Agent' } }).userAgent, 'Header Agent');
  assert.equal(profiles.applyProfileOptions({}, resolution).userAgent, 'Profile Agent');
  const metadata = profiles.profileMetadata(settings, 'http');
  assert.deepEqual(metadata.applied.browser, []); assert.ok(metadata.ignored.includes('viewport'));
  assert.ok(!JSON.stringify(metadata).includes('caller')); assert.ok(!JSON.stringify(metadata).includes('Profile Agent'));
  const browserMetadata = profiles.profileMetadata(settings, 'browser');
  assert.deepEqual(browserMetadata.ignored, []); assert.ok(browserMetadata.applied.browser.includes('viewport'));
  const key = profiles.profileCacheKey(settings);
  assert.equal(key, profiles.profileCacheKey({ ...settings, headers: { 'user-agent': 'Explicit Agent', 'x-mode': 'caller', 'accept-language': 'en-US' }, profileRotation: 'random' }));
  assert.notEqual(key, profiles.profileCacheKey({ ...settings, resolvedProfile: { ...settings.resolvedProfile, viewport: { width: 900, height: 400 } } }));
  assert.notEqual(key, profiles.profileCacheKey({ ...settings, headers: { ...settings.headers, 'x-mode': 'changed' } }));
});

test('persistent reservations survive fresh processes and serialize concurrent CLI reservations', async t => {
  const options = await temporary(t); const modulePath = path.resolve(__dirname, '../src/profiles');
  const code = `const p=require(${JSON.stringify(modulePath)});p.createProfileManager({persistent:true,profileDir:process.argv[1]}).resolve({profiles:['notebook-1','desktop-1','mobile-1']}).then(x=>process.stdout.write(x.resolvedProfile.id)).catch(e=>{console.error(e);process.exitCode=1})`;
  async function invoke() { return (await execFileAsync(process.execPath, ['-e', code, options.profileDir])).stdout; }
  assert.equal(await invoke(), 'notebook-1'); assert.equal(await invoke(), 'desktop-1'); assert.equal(await invoke(), 'mobile-1');
  const concurrent = await Promise.all(Array.from({ length: 18 }, invoke));
  for (const id of ['notebook-1', 'desktop-1', 'mobile-1']) assert.equal(concurrent.filter(value => value === id).length, 6);
  const manager = profiles.createProfileManager({ ...options, persistent: true });
  assert.equal((await manager.resolve({ profiles: ['desktop-1', 'notebook-1', 'mobile-1'] })).resolvedProfile.id, 'desktop-1');
  assert.equal(await invoke(), 'notebook-1');
  await manager.resetRotation(); assert.equal(await invoke(), 'notebook-1');
  const state = JSON.parse(await fs.readFile(path.join(options.profileDir, 'rotation-state.json'), 'utf8'));
  assert.equal(state.version, 1); assert.equal(Object.keys(state.pools).length, 1);
  assert.equal(JSON.stringify(state).includes('notebook'), false);
});

test('persistent state recovers missing/corrupt files, bounds ordered pool state, and honors aborts', async t => {
  const options = await temporary(t); const manager = profiles.createProfileManager({ ...options, persistent: true });
  const statePath = path.join(options.profileDir, 'rotation-state.json');
  for (const corrupt of ['', '{broken', JSON.stringify({ version: 1, pools: { bad: { next: 2 } } }), 'x'.repeat(150_000)]) {
    await fs.writeFile(statePath, corrupt);
    assert.equal((await manager.resolve()).resolvedProfile.id, 'notebook-1');
    assert.equal((await manager.resolve()).resolvedProfile.id, 'notebook-2');
  }
  await fs.unlink(statePath);
  assert.equal((await manager.resolve()).resolvedProfile.id, 'notebook-1');
  let count = 0;
  outer: for (const first of profiles.DEFAULT_PROFILE_IDS) for (const second of profiles.DEFAULT_PROFILE_IDS) if (first !== second) {
    await manager.resolve({ profiles: [first, second] }); if (++count > 132) break outer;
  }
  const state = JSON.parse(await fs.readFile(statePath, 'utf8'));
  assert.equal(Object.keys(state.pools).length, 128); assert.ok((await fs.stat(statePath)).size < 128 * 1024);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(manager.resolve({ signal: controller.signal }), { name: 'AbortError' });
  const before = await fs.readFile(statePath, 'utf8');
  await assert.rejects(manager.resolve({ profiles: ['notebook-1', 'unknown-profile'] }), /unknown request profile/);
  assert.equal(await fs.readFile(statePath, 'utf8'), before);
});

test('storage rejects symlinked state and malformed stored profiles without overwriting data', async t => {
  const options = await temporary(t); const target = path.join(options.profileDir, 'original.json');
  await fs.writeFile(target, JSON.stringify({ secret: true }));
  try { await fs.symlink(target, path.join(options.profileDir, 'profiles.json')); }
  catch (error) { if (process.platform === 'win32' && error.code === 'EPERM') return; throw error; }
  await assert.rejects(profiles.listProfiles(options));
  await assert.rejects(profiles.createProfile({ id: 'valid' }, options));
  assert.deepEqual(JSON.parse(await fs.readFile(target, 'utf8')), { secret: true });
  await fs.unlink(path.join(options.profileDir, 'profiles.json'));
  await fs.writeFile(path.join(options.profileDir, 'profiles.json'), '{broken');
  await assert.rejects(profiles.listProfiles(options), /invalid profile JSON/);
  await assert.rejects(profiles.createProfile({ id: 'valid' }, options), /invalid profile JSON/);
  assert.equal(await fs.readFile(path.join(options.profileDir, 'profiles.json'), 'utf8'), '{broken');
});
