/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'watch-widget',
  name: 'NefertitiWatchWidget',
  displayName: 'Nefertiti',
  // An extension of the watch app, so its identifier sits under the watch app's.
  bundleIdentifier: '.watch.widget',
  deploymentTarget: '10.0',
  // The group the watch app keeps the session in, and where the last list read is kept.
  entitlements: { 'com.apple.security.application-groups': ['group.dev.aiassist.nefertiti'] },
};
