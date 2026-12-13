/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'watch',
  name: 'NefertitiWatch',
  displayName: 'Nefertiti',
  bundleIdentifier: '.watch',
  icon: '../../assets/icon.png',
  colors: { $accent: '#dba94a' },
  deploymentTarget: '10.0',
  // The group on the watch that the app and its complications share: the session, and the last list read.
  entitlements: { 'com.apple.security.application-groups': ['group.dev.aiassist.nefertiti'] },
};
