'use strict';

module.exports = {
  ...require('./manager'),
  ...require('./http'),
  validateProfileOptions: require('./validation').validateProfileOptions,
  validateProfile: require('./validation').validateProfile,
  builtInProfiles: require('./presets').builtInProfiles,
  DEFAULT_PROFILE_IDS: require('./presets').DEFAULT_PROFILE_IDS,
  createProfile: require('./storage').createProfile,
  updateProfile: require('./storage').updateProfile,
  deleteProfile: require('./storage').deleteProfile,
  importProfiles: require('./storage').importProfiles,
  exportProfiles: require('./storage').exportProfiles,
  resetRotation: require('./rotation').resetRotation,
};
