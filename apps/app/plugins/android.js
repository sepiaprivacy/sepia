// What the generated Android project needs and app.json has no setting for. A config plugin, because android/ is generated
// and never committed (README "The Android app"). scripts/check-apk.mjs looks for the result in the built app.

const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { AndroidConfig, withAndroidColors, withAndroidColorsNight, withAndroidManifest, withAndroidStyles, withDangerousMod } = require('expo/config-plugins')

// Sepia and sepia on ink, from packages/brand/src/tokens.ts (a config plugin cannot load TypeScript; test/android.test.ts
// compares them). Android draws the text cursor and the selection handles in `colorAccent`, which is teal by default.
const ACCENT = { day: '#8A5A3B', night: '#C99B76' }

// Nothing leaves the phone in a backup or a move to the next one: the session is for this phone only, and everything else
// is on the server. `allowBackup: false` is not enough: from Android 12 some makers still copy an app's data to a new phone.
// https://developer.android.com/identity/data/autobackup#EnablingAutoBackup
const DOMAINS = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']
const none = (indent) => DOMAINS.map((d) => `${indent}<exclude domain="${d}" path="."/>`).join('\n')
const FILES = {
  'sepia_backup_rules.xml': `<?xml version="1.0" encoding="utf-8"?>
<!-- Android 11 and older. -->
<full-backup-content>
${none('  ')}
</full-backup-content>
`,
  'sepia_data_extraction_rules.xml': `<?xml version="1.0" encoding="utf-8"?>
<!-- Android 12 and newer. -->
<data-extraction-rules>
  <cloud-backup>
${none('    ')}
  </cloud-backup>
  <device-transfer>
${none('    ')}
  </device-transfer>
</data-extraction-rules>
`,
}

/**
 * Unencrypted calls, only to an API on this computer. app.config.js refuses a preview or production build with such an
 * address, so no app people get has this on. (A debug build allows it anyway, for Metro: Expo's debug manifest.)
 */
const isLocalApi = (url) => /^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?(\/|$)/.test(url ?? '')

function setApplication(application, apiUrl) {
  application.$['android:fullBackupContent'] = '@xml/sepia_backup_rules'
  application.$['android:dataExtractionRules'] = '@xml/sepia_data_extraction_rules'
  application.$['android:usesCleartextTraffic'] = String(isLocalApi(apiUrl))
  // Firebase Messaging would register this phone with Google at the first start. Not before somebody turns alerts on:
  // asking for the token does it then. https://firebase.google.com/docs/cloud-messaging/android/client#prevent-auto-init
  AndroidConfig.Manifest.addMetaDataItemToMainApplication(application, 'firebase_messaging_auto_init_enabled', 'false')
}

module.exports = (config) => {
  config = withAndroidManifest(config, (c) => {
    setApplication(AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults), process.env.EXPO_PUBLIC_API_URL)
    return c
  })
  config = withDangerousMod(config, [
    'android',
    (c) => {
      const dir = join(c.modRequest.platformProjectRoot, 'app/src/main/res/xml')
      mkdirSync(dir, { recursive: true })
      for (const [name, text] of Object.entries(FILES)) writeFileSync(join(dir, name), text)
      return c
    },
  ])
  const accent = (value) => (c) => {
    c.modResults = AndroidConfig.Colors.assignColorValue(c.modResults, { name: 'accent', value })
    return c
  }
  config = withAndroidColors(config, accent(ACCENT.day))
  config = withAndroidColorsNight(config, accent(ACCENT.night))
  return withAndroidStyles(config, (c) => {
    c.modResults = AndroidConfig.Styles.assignStylesValue(c.modResults, { add: true, parent: AndroidConfig.Styles.getAppThemeGroup(), name: 'colorAccent', value: '@color/accent' })
    return c
  })
}
Object.assign(module.exports, { setApplication, isLocalApi, ACCENT, FILES })
