const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
} = require('expo/config-plugins');

/**
 * Release builds deliberately allow HTTP only on the phone's loopback host.
 * The USB ADB reverse rule forwards that endpoint without enabling cleartext
 * requests to arbitrary devices or weakening HTTPS for the Render Gateway.
 * `includeSubdomains="false"` is stated explicitly because release lint
 * (`lintVitalRelease`, NetworkSecurityConfig) fails the APK build without it;
 * it keeps the exception to the exact `localhost` host.
 */
function withUsbGateway(config) {
  config = withAndroidManifest(config, mod => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$['android:networkSecurityConfig'] = '@xml/discordia_network_security';
    return mod;
  });
  return withDangerousMod(config, [
    'android',
    mod => {
      const directory = join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, 'discordia_network_security.xml'),
        '<?xml version="1.0" encoding="utf-8"?>\n' +
          '<network-security-config>\n' +
          '  <base-config cleartextTrafficPermitted="false" />\n' +
          '  <domain-config cleartextTrafficPermitted="true">\n' +
          '    <domain includeSubdomains="false">localhost</domain>\n' +
          '  </domain-config>\n' +
          '</network-security-config>\n',
      );
      return mod;
    },
  ]);
}

/**
 * Expo configuration layered over app.json, which remains the maintained base.
 *
 * GOOGLE_SERVICES_JSON is a build-time path to the Firebase Android
 * google-services.json registered for com.anonymous.discordiamobile. That file
 * is never committed. When the variable is absent the build has no FCM client
 * configuration, so `extra.pushNotifications` stays false and the app hides
 * its push controls instead of asking for a permission it cannot use.
 */
module.exports = ({ config }) => {
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON?.trim();
  return withUsbGateway({
    ...config,
    android: {
      ...config.android,
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
    extra: { ...config.extra, pushNotifications: Boolean(googleServicesFile) },
  });
};
