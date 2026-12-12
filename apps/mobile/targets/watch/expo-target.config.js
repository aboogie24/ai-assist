/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'watch',
  name: 'NefertitiWatch',
  displayName: 'Nefertiti',
  bundleIdentifier: '.watch',
  icon: '../../assets/icon.png',
  colors: { $accent: '#dba94a' },
  deploymentTarget: '10.0',
  // The watch keeps the session in its own keychain, so it takes no App Group.
  entitlements: {},
};
