'use strict';

// Apply the selected request profile before any navigation. All emulation uses
// Puppeteer's public APIs; Chromium remains the underlying browser engine.
async function applyBrowserProfile(page, options, signal) {
  const { abortable } = require('../capture/http');
  const profile = options.resolvedProfile;
  const apply = async (method, value) => {
    // Existing custom launchers may implement only the capture APIs they need.
    if (typeof page[method] === 'function') await abortable(page[method](value), signal);
  };
  if (options.userAgent) await apply('setUserAgent', options.userAgent);
  if (!profile) return;
  if (profile.viewport || ['deviceScaleFactor', 'isMobile', 'hasTouch'].some(key => profile[key] !== undefined)) {
    const viewport = profile.viewport || page.viewport?.() || { width: 800, height: 600 };
    await apply('setViewport', {
      width: viewport.width,
      height: viewport.height,
      ...(profile.deviceScaleFactor === undefined ? {} : { deviceScaleFactor: profile.deviceScaleFactor }),
      ...(profile.isMobile === undefined ? {} : { isMobile: profile.isMobile }),
      ...(profile.hasTouch === undefined ? {} : { hasTouch: profile.hasTouch }),
    });
  }
  if (profile.locale) await apply('emulateLocale', profile.locale);
  if (profile.timezone) await apply('emulateTimezone', profile.timezone);
  const features = [];
  if (profile.colorScheme) features.push({ name: 'prefers-color-scheme', value: profile.colorScheme });
  if (profile.reducedMotion) features.push({ name: 'prefers-reduced-motion', value: profile.reducedMotion });
  if (features.length) await apply('emulateMediaFeatures', features);
}

module.exports = { applyBrowserProfile };
