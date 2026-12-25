// app.json holds the app. This adds only what comes from the environment of a build, so no account id is in the repo:
// the Expo project (`eas init` prints it), which phone alerts and EAS builds need. Without it the app builds and runs,
// and alerts stay off (src/lib/push.ts). README "Store builds" says where each value is set.
module.exports = ({ config }) => {
  const env = process.env
  // EAS names the profile it builds. An app for people that calls nobody, or a fixture, must fail here and not in a
  // reviewer's hands: src/lib/config.ts falls back to a local API.
  if (env.EAS_BUILD_PROFILE === 'preview' || env.EAS_BUILD_PROFILE === 'production') {
    if (!env.EXPO_PUBLIC_API_URL?.startsWith('https://')) throw new Error(`EXPO_PUBLIC_API_URL must be an https address in a ${env.EAS_BUILD_PROFILE} build`)
    if (env.EXPO_PUBLIC_MODE !== 'cloud') throw new Error(`EXPO_PUBLIC_MODE must be cloud in a ${env.EAS_BUILD_PROFILE} build`)
    if (env.EXPO_PUBLIC_API_MOCK || env.EXPO_PUBLIC_SELF_TOKEN) throw new Error(`EXPO_PUBLIC_API_MOCK and EXPO_PUBLIC_SELF_TOKEN must not be set in a ${env.EAS_BUILD_PROFILE} build`)
  }
  return env.EAS_PROJECT_ID ? { ...config, extra: { ...config.extra, eas: { projectId: env.EAS_PROJECT_ID } } } : config
}
