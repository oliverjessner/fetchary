'use strict';

const { createHash } = require('node:crypto');
const { DEFAULT_USER_AGENT } = require('./presets');
const BROWSER_FIELDS = ['viewport', 'deviceScaleFactor', 'isMobile', 'hasTouch', 'locale', 'timezone', 'colorScheme', 'reducedMotion'];
function applyProfileOptions(settings, resolution, originalOptions = {}) {
  const profile = resolution.resolvedProfile;
  const headers = new Headers(profile.headers);
  if (profile.acceptLanguage !== undefined && !headers.has('accept-language')) headers.set('accept-language', profile.acceptLanguage);
  const explicit = new Headers(originalOptions.headers ?? settings.headers);
  for (const [name, value] of explicit) headers.set(name, value);
  const userAgent = originalOptions.userAgent ?? explicit.get('user-agent') ?? profile.userAgent ?? headers.get('user-agent') ?? DEFAULT_USER_AGENT;
  // Canonicalize the effective UA in one place: the HTTP transport, browser
  // interception and capture key must all describe the same request.
  headers.set('user-agent', userAgent);
  let browserLanguage = profile.locale;
  if (!browserLanguage) {
    try { browserLanguage = Intl.getCanonicalLocales(headers.get('accept-language')?.split(',')[0].split(';')[0].trim() || [])[0]; } catch {}
  }
  return { ...settings, ...resolution, headers: Object.fromEntries(headers), userAgent, browserUserAgent: userAgent, browserLanguage };
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
function profileCacheKey(settings) {
  const profile = settings.resolvedProfile || {};
  // Names, descriptions and selection strategy do not affect captures. Every
  // effective HTTP and browser setting does, including overrides of a preset.
  const effective = { id: profile.id, userAgent: settings.userAgent, browserUserAgent: settings.browserUserAgent,
    headers: Object.fromEntries(new Headers(settings.headers)), browserLanguage: settings.browserLanguage };
  for (const name of BROWSER_FIELDS) if (profile[name] !== undefined) effective[name] = profile[name];
  return createHash('sha256').update(JSON.stringify(stable(effective))).digest('hex');
}
function profileMetadata(settings, captureMode) {
  const profile = settings.resolvedProfile;
  if (!profile) return undefined;
  const browser = BROWSER_FIELDS.filter(name => profile[name] !== undefined);
  const http = ['userAgent'];
  if (new Headers(settings.headers).has('accept-language')) http.push('acceptLanguage');
  if ([...new Headers(settings.headers).keys()].some(name => !['user-agent', 'accept-language'].includes(name))) http.push('headers');
  return { id: profile.id, name: profile.name, category: profile.category, rotation: settings.profileRotation, builtIn: profile.builtIn,
    ...(profile.viewport ? { viewport: { ...profile.viewport } } : {}),
    applied: { http, browser: captureMode === 'browser' ? browser : [] }, ignored: captureMode === 'browser' ? [] : browser };
}
module.exports = { applyProfileOptions, profileCacheKey, profileMetadata };
