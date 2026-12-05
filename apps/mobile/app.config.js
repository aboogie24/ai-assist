const { withAndroidManifest } = require('expo/config-plugins');

/**
 * The app talks to the owner's own server, which on a home network is plain http (http://192.168.x.x:4000).
 * Android blocks plain http in a release build unless the manifest allows it. The `usesCleartextTraffic` key in
 * app.json is not read by Expo, so a debug build worked (its own manifest allows it) and a release build could
 * not reach any server. This sets it in the manifest every build uses.
 */
module.exports = ({ config }) =>
  withAndroidManifest(config, (c) => {
    c.modResults.manifest.application[0].$['android:usesCleartextTraffic'] = 'true';
    return c;
  });
