const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

/**
 * The app talks to the owner's own server, which on a home network is plain http (http://192.168.x.x:4000).
 * Android blocks plain http in a release build unless the manifest allows it. The `usesCleartextTraffic` key in
 * app.json is not read by Expo, so a debug build worked (its own manifest allows it) and a release build could
 * not reach any server. This sets it in the manifest every build uses.
 */
const KEEP_START = '# nefertiti: keep rules (written by app.config.js)';
const KEEP_END = '# nefertiti: end';
/**
 * A release build shrinks the Java and Kotlin code, and the shrinker removed the no-argument constructor of the
 * background worker's database (androidx.work's WorkDatabase_Impl, brought in by expo-background-task). It is only
 * ever reached by name at start-up, so the release app crashed before it drew anything. Every such database class
 * is made that way, so the rule keeps the constructor of all of them.
 */
const KEEP_RULES = ['-keep class * extends androidx.room.RoomDatabase { <init>(); }'];

/** Writes the keep rules into the Android project's shrinker rules, replacing what an earlier run wrote. */
const withKeepRules = (config) =>
  withDangerousMod(config, [
    'android',
    (c) => {
      const file = path.join(c.modRequest.platformProjectRoot, 'app', 'proguard-rules.pro');
      const had = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      const from = had.indexOf(KEEP_START);
      const to = had.indexOf(KEEP_END);
      const rest = from >= 0 && to > from ? had.slice(0, from) + had.slice(to + KEEP_END.length) : had;
      fs.writeFileSync(file, `${rest.trimEnd()}\n\n${[KEEP_START, ...KEEP_RULES, KEEP_END].join('\n')}\n`);
      return c;
    },
  ]);

module.exports = ({ config }) => {
  // The widget and watch targets are signed by the same Apple team as the app. EAS signs with the credentials it
  // keeps, so this is only needed to sign a build made in Xcode on this machine: APPLE_TEAM_ID=XXXXXXXXXX.
  if (process.env.APPLE_TEAM_ID) config.ios = { ...config.ios, appleTeamId: process.env.APPLE_TEAM_ID };
  return withKeepRules(
    withAndroidManifest(config, (c) => {
      c.modResults.manifest.application[0].$['android:usesCleartextTraffic'] = 'true';
      return c;
    }),
  );
};
