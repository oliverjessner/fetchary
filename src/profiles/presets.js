'use strict';

const { validateProfile, deepFreeze } = require('./validation');
const DEFAULT_USER_AGENT = 'fetchary/2.0';
const devices = [
  ['notebook-1', 1280, 800, 1], ['notebook-2', 1440, 900, 2], ['notebook-3', 1536, 864, 1.25],
  ['desktop-1', 1920, 1080, 1], ['desktop-2', 2560, 1440, 1], ['desktop-3', 3840, 2160, 2],
  ['mobile-1', 390, 844, 3], ['mobile-2', 360, 800, 3], ['mobile-3', 412, 915, 2.625],
  ['tablet-1', 768, 1024, 2], ['tablet-2', 820, 1180, 2], ['tablet-3', 1024, 1366, 2],
];
const builtInProfiles = deepFreeze([...devices.map(([id, width, height, deviceScaleFactor]) => {
  const category = id.split('-')[0];
  const mobile = category === 'mobile'; const touch = mobile || category === 'tablet';
  const platform = touch ? 'Linux; Android 14' : 'X11; Linux x86_64';
  return validateProfile({ id, name: `${category[0].toUpperCase()}${category.slice(1)} ${id.split('-')[1]}`,
    description: `Representative ${category} configuration for responsive extraction.`, category,
    userAgent: `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0${mobile ? ' Mobile' : ''} Safari/537.36 Fetchary/2.0`,
    acceptLanguage: 'en-US,en;q=0.9', locale: 'en-US', timezone: 'UTC', viewport: { width, height }, deviceScaleFactor,
    isMobile: touch, hasTouch: touch, colorScheme: 'light', reducedMotion: 'no-preference' }, { builtIn: true });
}), validateProfile({ id: 'fetchary-native', name: 'Fetchary native', category: 'native',
  description: 'Original Fetchary HTTP and Chromium defaults.', userAgent: DEFAULT_USER_AGENT }, { builtIn: true })]);
const lookup = new Map(builtInProfiles.map(profile => [profile.id, profile]));
const builtInById = Object.freeze({ get: id => lookup.get(id), has: id => lookup.has(id) });
const DEFAULT_PROFILE_IDS = deepFreeze(builtInProfiles.map(profile => profile.id));
module.exports = { builtInProfiles, builtInById, DEFAULT_PROFILE_IDS, DEFAULT_USER_AGENT };
