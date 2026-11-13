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
  return {
    ...config,
    android: {
      ...config.android,
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
    extra: { ...config.extra, pushNotifications: Boolean(googleServicesFile) },
  };
};
