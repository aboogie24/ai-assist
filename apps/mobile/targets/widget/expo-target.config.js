/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'widget',
  name: 'NefertitiWidget',
  displayName: 'Nefertiti',
  bundleIdentifier: '.widget',
  // Ticking a task off from the widget needs iOS 17.
  deploymentTarget: '17.0',
  // The App Group the phone app shares: it is where the app leaves the session for the widget, and where the
  // widget keeps the last list it read.
  entitlements: { 'com.apple.security.application-groups': ['group.dev.aiassist.nefertiti'] },
};
