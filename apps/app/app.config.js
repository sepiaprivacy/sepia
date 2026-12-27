// app.json holds the app. This adds only what comes from the environment of a build, so no account id is in the repo:
// the Expo project (`eas init` prints it), which phone alerts and EAS builds need. Without it the app builds and runs,
// and alerts stay off (src/lib/push.ts). Android delivers alerts through Firebase, so there they need its settings file too:
// GOOGLE_SERVICES_JSON is the path to it. README "Store builds" says where each value is set.
// The iPhone app's privacy manifest comes from store/privacy.json, the one list the store forms are answered from too.
const privacy = require('./store/privacy.json')

/** https://developer.apple.com/documentation/bundleresources/privacy-manifest-files */
const privacyManifest = {
  NSPrivacyTracking: privacy.tracking,
  NSPrivacyTrackingDomains: [],
  NSPrivacyCollectedDataTypes: privacy.types.map((t) => ({
    NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${t.apple.type}`,
    NSPrivacyCollectedDataTypeLinked: true,
    NSPrivacyCollectedDataTypeTracking: false,
    NSPrivacyCollectedDataTypePurposes: t.apple.purposes.map((p) => `NSPrivacyCollectedDataTypePurpose${p}`),
  })),
  // The libraries' own reasons, repeated: Apple does not read every manifest of a library that is linked statically
  // (https://docs.expo.dev/guides/apple-privacy/). test/store.test.ts compares them with the libraries installed.
  NSPrivacyAccessedAPITypes: Object.entries(privacy.requiredReasonApis).map(([api, reasons]) => ({ NSPrivacyAccessedAPIType: `NSPrivacyAccessedAPICategory${api}`, NSPrivacyAccessedAPITypeReasons: reasons })),
}

module.exports = ({ config: base }) => {
  const config = { ...base, ios: { ...base.ios, privacyManifests: privacyManifest } }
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
    // No Google sign-in in the phone apps. Its way back is an address of the app's scheme with the whole session in it
    // (@better-auth/expo adds `cookie=`), and another app can claim that scheme: https://www.rfc-editor.org/rfc/rfc8252#section-8.1
    // It could come back with Google's own sign-in on the phone, which uses no such address. On the iPhone it would also need a
    // login that hides the email address: https://developer.apple.com/app-store/review/guidelines/#login-services (4.8).
    if (env.EXPO_PUBLIC_AUTH_GOOGLE) throw new Error(`EXPO_PUBLIC_AUTH_GOOGLE must not be set in a ${env.EAS_BUILD_PROFILE} build: it puts the session into an address (docs/store-review.md)`)
    // An iPhone app that cannot sell its plans is refused (2.1(b)), and one that only honors plans from elsewhere is not
    // allowed (3.1.3(b)). `preview` may be built without the key: it is for the team, before the store is set up.
    if (env.EAS_BUILD_PROFILE === 'production' && env.EAS_BUILD_PLATFORM === 'ios' && !env.EXPO_PUBLIC_REVENUECAT_IOS_KEY) throw new Error('EXPO_PUBLIC_REVENUECAT_IOS_KEY is missing: an iPhone build for the App Store must be able to sell the plans (docs/billing.md "The way to live")')
  }
  // The web's store. Only a Stripe Billing key sells there, and with a sandbox key nobody is charged: a build for people
  // stops here. A staging build that is meant to use the sandbox says so. https://www.revenuecat.com/docs/web/integrations/stripe
  const webKey = env.EXPO_PUBLIC_REVENUECAT_WEB_KEY
  if (webKey && !webKey.startsWith('strp_')) throw new Error('EXPO_PUBLIC_REVENUECAT_WEB_KEY must be the public key of the Stripe app in RevenueCat, which starts with strp_ (docs/billing.md "Stripe")')
  if (webKey?.startsWith('strp_sb_') && env.NODE_ENV === 'production' && env.EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX !== '1') throw new Error('EXPO_PUBLIC_REVENUECAT_WEB_KEY is a sandbox key: nobody would be charged. Use the live key (strp_...), or set EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX=1 for a staging build')
  if (env.EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX && env.EAS_BUILD_PROFILE) throw new Error('EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX is for a web build, and never for a phone app')
  const extra = { ...config.extra, ...(env.EAS_PROJECT_ID ? { eas: { projectId: env.EAS_PROJECT_ID } } : {}), ...(env.GOOGLE_SERVICES_JSON ? { androidAlerts: true } : {}) }
  const android = env.GOOGLE_SERVICES_JSON ? { ...config.android, googleServicesFile: env.GOOGLE_SERVICES_JSON } : config.android
  return { ...config, android, ...(Object.keys(extra).length ? { extra } : {}) }
}
