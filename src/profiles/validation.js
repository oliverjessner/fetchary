'use strict';

const { FetcharyValidationError } = require('../errors');
const fail = message => { throw new FetcharyValidationError(message); };
const CATEGORIES = ['notebook', 'desktop', 'mobile', 'tablet', 'custom', 'native'];
const STRATEGIES = ['round-robin', 'random', 'off'];
const FIELDS = new Set(['id', 'name', 'description', 'category', 'userAgent', 'headers', 'acceptLanguage', 'locale', 'timezone', 'viewport', 'deviceScaleFactor', 'isMobile', 'hasTouch', 'colorScheme', 'reducedMotion', 'builtIn']);
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(`${label} must be a plain object`);
  for (const key of Object.keys(value)) if (RESERVED.has(key)) fail(`${label} contains a forbidden property`);
  return value;
}
function profileId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || RESERVED.has(id)) fail('profile ID must contain 1–64 lowercase letters, digits, underscores or hyphens, starting with a letter or digit');
  return id;
}
function string(value, name, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) fail(`${name} must be a non-empty string of at most ${max} characters without control characters`);
  return value;
}
function httpValue(value, name, max) {
  const result = string(value, `profile ${name}`, max);
  try { new Headers([[name === 'userAgent' ? 'user-agent' : 'accept-language', result]]); }
  catch { fail(`profile ${name} must contain a valid HTTP header value`); }
  return result;
}
function profileHeaders(value) {
  record(value, 'profile headers');
  if (Object.keys(value).length > 64) fail('profile headers may contain at most 64 entries');
  const headers = new Headers();
  for (const [key, raw] of Object.entries(value)) {
    const name = key.toLowerCase();
    if (/authorization|cookie|token|api[-_]?key|secret|password|session/i.test(name)) fail('request profiles cannot contain credentials or session headers; use the existing authentication options');
    if (/^(?:host|connection|content-length|content-encoding|accept-encoding|transfer-encoding|trailer|te|upgrade|expect|keep-alive|forwarded)$/.test(name) || /^(?:sec-|proxy-|x-forwarded-)/.test(name)) fail(`header ${name} is not supported in a request profile`);
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) fail('profile contains an invalid header name');
    if (typeof raw !== 'string' || raw.length > 4096 || /[\x00-\x1f\x7f]/.test(raw)) fail(`profile header ${name} must be a string without control characters, at most 4096 characters`);
    if (headers.has(name)) fail(`duplicate profile header ${name}`);
    try { headers.set(name, raw); } catch { fail(`invalid profile header ${name}`); }
  }
  return Object.fromEntries(headers);
}
function validateProfile(input, { builtIn = false } = {}) {
  record(input, 'profile');
  for (const key of Object.keys(input)) if (!FIELDS.has(key)) fail(`unsupported request profile property: ${key}`);
  if (input.builtIn !== undefined && typeof input.builtIn !== 'boolean') fail('profile builtIn metadata must be a boolean');
  const profile = { id: profileId(input.id), name: input.name === undefined ? input.id : string(input.name, 'profile name', 120), category: input.category ?? 'custom' };
  if (!CATEGORIES.includes(profile.category)) fail(`profile category must be ${CATEGORIES.join(', ')}`);
  if (input.description !== undefined) profile.description = string(input.description, 'profile description', 1000);
  if (input.userAgent !== undefined) profile.userAgent = httpValue(input.userAgent, 'userAgent', 1024);
  if (input.headers !== undefined) profile.headers = profileHeaders(input.headers);
  if (input.acceptLanguage !== undefined) profile.acceptLanguage = httpValue(input.acceptLanguage, 'acceptLanguage', 256);
  if (input.locale !== undefined) {
    try { profile.locale = Intl.getCanonicalLocales(string(input.locale, 'profile locale', 100))[0]; } catch { fail('profile locale must be a valid language tag such as en-US or de-AT'); }
  }
  if (input.timezone !== undefined) {
    try {
      const timezone = string(input.timezone, 'profile timezone', 100);
      if (/^[+-]/.test(timezone)) throw new RangeError();
      profile.timezone = new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone;
    } catch { fail('profile timezone must be a supported IANA timezone such as Europe/Vienna'); }
  }
  if (input.viewport !== undefined) {
    record(input.viewport, 'profile viewport');
    if (Object.keys(input.viewport).some(key => !['width', 'height'].includes(key))) fail('profile viewport supports only width and height');
    for (const key of ['width', 'height']) if (!Number.isSafeInteger(input.viewport[key]) || input.viewport[key] < 1 || input.viewport[key] > 16384) fail(`profile viewport ${key} must be an integer between 1 and 16384`);
    profile.viewport = { width: input.viewport.width, height: input.viewport.height };
  }
  if (input.deviceScaleFactor !== undefined) {
    if (typeof input.deviceScaleFactor !== 'number' || !Number.isFinite(input.deviceScaleFactor) || input.deviceScaleFactor < 0.1 || input.deviceScaleFactor > 10) fail('profile deviceScaleFactor must be between 0.1 and 10');
    profile.deviceScaleFactor = input.deviceScaleFactor;
  }
  for (const key of ['isMobile', 'hasTouch']) if (input[key] !== undefined) {
    if (typeof input[key] !== 'boolean') fail(`profile ${key} must be a boolean`);
    profile[key] = input[key];
  }
  for (const [key, values] of [['colorScheme', ['light', 'dark', 'no-preference']], ['reducedMotion', ['reduce', 'no-preference']]]) if (input[key] !== undefined) {
    if (!values.includes(input[key])) fail(`profile ${key} must be ${values.join(', ')}`);
    profile[key] = input[key];
  }
  return { ...profile, builtIn };
}
function authenticated(options) {
  if (options.authenticated || options.cookieFile || options.cookiesFromBrowser || options.session || options.cookieJar) return true;
  let headers;
  try { headers = new Headers(options.headers); } catch { fail('invalid request headers'); }
  return ['authorization', 'cookie', 'proxy-authorization'].some(name => headers.has(name));
}
function validateProfileOptions(options = {}) {
  const result = {};
  if (options.profileDir !== undefined) {
    result.profileDir = string(options.profileDir, 'profileDir', 4096);
  }
  if (options.profileRotation !== undefined) {
    if (!STRATEGIES.includes(options.profileRotation)) fail('profileRotation must be round-robin, random or off');
    result.profileRotation = options.profileRotation;
  }
  if (options.profile !== undefined) result.profile = typeof options.profile === 'string' ? profileId(options.profile) : validateProfile(options.profile);
  // builtIn is internal metadata, not user input; clone it away before a second validation.
  if (result.profile && typeof result.profile === 'object') {
    delete result.profile.builtIn;
    const builtIn = require('./presets').builtInById.get(result.profile.id);
    if (builtIn) {
      const { builtIn: ignored, ...expected } = builtIn;
      // The built-in object returned by getProfile is reusable as configuration,
      // but its reserved ID cannot be used to redefine any preset properties.
      if (JSON.stringify(result.profile) !== JSON.stringify(expected)) fail(`built-in profile ${builtIn.id} cannot be changed; use a new custom profile ID`);
    }
  }
  if (options.profiles !== undefined) {
    if (!Array.isArray(options.profiles) || options.profiles.length < 1 || options.profiles.length > 256) fail('profiles must be a non-empty array of at most 256 profile IDs');
    result.profiles = options.profiles.map(profileId);
    if (new Set(result.profiles).size !== result.profiles.length) fail('profiles must not contain duplicate IDs');
  }
  if (result.profile !== undefined && result.profiles !== undefined) fail('profile and profiles cannot be combined; select one fixed profile or a rotation pool');
  if (result.profile !== undefined && result.profileRotation !== undefined && result.profileRotation !== 'off') fail('a fixed profile disables rotation; remove profileRotation or set it to off');
  if (authenticated(options) && (result.profiles !== undefined || result.profileRotation !== undefined && result.profileRotation !== 'off')) fail('authenticated extraction cannot use rotation pools or active profile rotation; use a fixed profile or profileRotation: off');
  return result;
}
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}
module.exports = { profileId, validateProfile, validateProfileOptions, authenticated, deepFreeze, record, fail };
