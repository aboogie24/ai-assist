const { withAndroidManifest } = require('expo/config-plugins');

/**
 * The app talks to the owner's own server, which on a home network is plain http (http://192.168.x.x:4000).
 * Android blocks plain http in a release build unless the manifest allows it. The `usesCleartextTraffic` key in
 * app.json is not read by Expo, so a debug build worked (its own manifest allows it) and a release build could
 * not reach any server. This sets it in the manifest every build uses.
 */
module.exports = ({ config }) => {
  // The widget and watch targets are signed by the same Apple team as the app. EAS signs with the credentials it
  // keeps, so this is only needed to sign a build made in Xcode on this machine: APPLE_TEAM_ID=XXXXXXXXXX.
  if (process.env.APPLE_TEAM_ID) config.ios = { ...config.ios, appleTeamId: process.env.APPLE_TEAM_ID };
  return withAndroidManifest(config, (c) => {
    c.modResults.manifest.application[0].$['android:usesCleartextTraffic'] = 'true';
    return c;
  });
};
