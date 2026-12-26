// app.json holds the app. This adds only what comes from the environment of a build, so no account id is in the repo:
// the Expo project (`eas init` prints it), which phone alerts and EAS builds need. Without it the app builds and runs,
// and alerts stay off (src/lib/push.ts). Android delivers alerts through Firebase, so there they need its settings file too:
// GOOGLE_SERVICES_JSON is the path to it. README "Store builds" says where each value is set.
module.exports = ({ config }) => {
  const env = process.env
  // EAS names the profile it builds. An app for people that calls nobody, or a fixture, must fail here and not in a
  // reviewer's hands: src/lib/config.ts falls back to a local API.
  if (env.EAS_BUILD_PROFILE === 'preview' || env.EAS_BUILD_PROFILE === 'production') {
    if (!env.EXPO_PUBLIC_API_URL?.startsWith('https://')) throw new Error(`EXPO_PUBLIC_API_URL must be an https address in a ${env.EAS_BUILD_PROFILE} build`)
    if (env.EXPO_PUBLIC_MODE !== 'cloud') throw new Error(`EXPO_PUBLIC_MODE must be cloud in a ${env.EAS_BUILD_PROFILE} build`)
    if (env.EXPO_PUBLIC_API_MOCK || env.EXPO_PUBLIC_SELF_TOKEN) throw new Error(`EXPO_PUBLIC_API_MOCK and EXPO_PUBLIC_SELF_TOKEN must not be set in a ${env.EAS_BUILD_PROFILE} build`)
    if (env.EXPO_PUBLIC_REVENUECAT_PROXY) throw new Error(`EXPO_PUBLIC_REVENUECAT_PROXY must not be set in a ${env.EAS_BUILD_PROFILE} build`)
    // RevenueCat's Test Store key (test_) sells nothing real, and the SDK stops a release build that has one.
    // https://www.revenuecat.com/docs/test-and-launch/launch-checklist
    for (const [name, prefix] of [['EXPO_PUBLIC_REVENUECAT_IOS_KEY', 'appl_'], ['EXPO_PUBLIC_REVENUECAT_ANDROID_KEY', 'goog_']]) if (env[name] && !env[name].startsWith(prefix)) throw new Error(`${name} must be the public key of the store app, which starts with ${prefix}`)
  }
  const extra = { ...config.extra, ...(env.EAS_PROJECT_ID ? { eas: { projectId: env.EAS_PROJECT_ID } } : {}), ...(env.GOOGLE_SERVICES_JSON ? { androidAlerts: true } : {}) }
  const android = env.GOOGLE_SERVICES_JSON ? { ...config.android, googleServicesFile: env.GOOGLE_SERVICES_JSON } : config.android
  return { ...config, android, ...(Object.keys(extra).length ? { extra } : {}) }
}
