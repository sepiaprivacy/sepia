#!/usr/bin/env node
// Looks into a built APK and compares it with what we say about it. app.json is only what we asked for: every library
// adds to the app's manifest, and an update of one can add a permission. Then this stops, and somebody decides.
//
//   node apps/app/scripts/check-apk.mjs --apk sepia.apk --aapt2 $ANDROID_HOME/build-tools/37.0.0/aapt2

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

/**
 * What Google Play asks of a new app or an update today, and what the hosted API needs. Look again each summer.
 * Target: https://developer.android.com/google/play/requirements/target-sdk (36 since August 31, 2026).
 * Billing: https://developer.android.com/google/play/billing/deprecation-faq (8 since August 31, 2026; 9 in August 2028).
 */
export const PLAY = { targetSdk: 36, billing: 8 }
/** Android 7. React Native's and Expo's own limit. */
const MIN_SDK = 24

/** `aapt2 dump xmltree` as nested elements: { name, attrs, children }. */
export function parseTree(dump) {
  const root = { name: '', attrs: {}, children: [] }
  const open = [{ depth: -1, node: root }]
  for (const line of dump.split('\n')) {
    const depth = line.search(/\S/)
    const element = line.match(/^\s*E: ([\w.:-]+)/)
    if (element) {
      while (open.at(-1).depth >= depth) open.pop()
      const node = { name: element[1], attrs: {}, children: [] }
      open.at(-1).node.children.push(node)
      open.push({ depth, node })
      continue
    }
    // A: http://schemas.android.com/apk/res/android:name(0x01010003)="x" (Raw: "x")    or    A: package="x"
    const attr = line.match(/^\s*A: (?:\S*?:)?([\w-]+)(?:\(0x[\da-f]+\))?=(?:"((?:[^"\\]|\\.)*)"|(\S+))/i)
    if (attr) open.at(-1).node.attrs[attr[1]] = attr[2] ?? attr[3]
  }
  return root.children[0]
}

const all = (node, name) => node.children.flatMap((c) => [...(c.name === name ? [c] : []), ...all(c, name)])
const major = (v) => Number(String(v ?? '').split('.')[0]) || 0

/** Everything that is not as promised, in words. `permissions`: the ones we stand behind (android-permissions.json). */
export function problems(manifest, permissions, { apiUrl } = {}) {
  const out = []
  const want = (ok, words) => ok || out.push(words)
  const asked = new Set(all(manifest, 'uses-permission').concat(all(manifest, 'uses-permission-sdk-23')).map((p) => p.attrs.name))
  for (const p of asked) want(p in permissions, `asks for ${p}, which is not in android-permissions.json: block it in app.json or give the reason`)
  for (const p of Object.keys(permissions)) want(asked.has(p), `does not ask for ${p} any more: take it out of android-permissions.json`)

  const sdk = all(manifest, 'uses-sdk')[0]?.attrs ?? {}
  want(Number(sdk.targetSdkVersion) >= PLAY.targetSdk, `targets Android API ${sdk.targetSdkVersion}, Google Play asks for ${PLAY.targetSdk}`)
  want(Number(sdk.minSdkVersion) === MIN_SDK, `runs from API ${sdk.minSdkVersion}, the store page says ${MIN_SDK} (Android 7)`)

  const app = all(manifest, 'application')[0]
  const yes = (v) => v === 'true' || v === '0xffffffff'
  want(!yes(app.attrs.debuggable), 'can be debugged')
  want('allowBackup' in app.attrs && !yes(app.attrs.allowBackup), 'allows backups')
  want('dataExtractionRules' in app.attrs && 'fullBackupContent' in app.attrs, 'has no rules against copying its data to another phone')
  const local = /^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)\b/.test(apiUrl ?? '')
  want('usesCleartextTraffic' in app.attrs && yes(app.attrs.usesCleartextTraffic) === local, local ? 'cannot reach the local API it was built for' : 'allows unencrypted connections')
  want(yes(app.attrs.enableOnBackInvokedCallback), 'does not take the back gesture of Android 13 and newer')

  const meta = Object.fromEntries(all(app, 'meta-data').map((m) => [m.attrs.name, m.attrs.value ?? m.attrs.resource]))
  want(major(meta['com.google.android.play.billingclient.version']) >= PLAY.billing, `has Play Billing ${meta['com.google.android.play.billingclient.version']}, Google Play asks for ${PLAY.billing}`)
  want('firebase_messaging_auto_init_enabled' in meta && !yes(meta.firebase_messaging_auto_init_enabled), 'registers with Firebase before anybody turned alerts on')
  want('expo.modules.notifications.default_notification_icon' in meta, 'has no icon for alerts')

  // What other apps can start. The receivers take messages only from who holds a permission: Google Play services, the
  // Amazon store (RevenueCat brings it along), and a developer's cable (AndroidX, to warm the app up after an install).
  const entry = new Set(['com.sepiaprivacy.app.MainActivity', 'com.google.firebase.iid.FirebaseInstanceIdReceiver', 'com.amazon.device.iap.ResponseReceiver', 'androidx.profileinstaller.ProfileInstallReceiver'])
  for (const kind of ['activity', 'activity-alias', 'service', 'receiver', 'provider']) {
    for (const c of all(app, kind)) if (yes(c.attrs.exported) && !(entry.has(c.attrs.name) && (c.attrs.permission || kind === 'activity'))) want(false, `lets other apps start ${c.attrs.name}${c.attrs.permission ? ` (with ${c.attrs.permission})` : ''}`)
  }
  const links = all(app, 'intent-filter').filter((f) => all(f, 'data').some((d) => d.attrs.scheme === 'https'))
  want(links.length > 0 && links.every((f) => yes(f.attrs.autoVerify)), 'does not claim our web addresses')
  return out
}

/** The alignment of the loadable parts of an ELF library, read from its program headers (64-bit, little-endian). */
export function loadAlignments(elf) {
  if (elf.readUInt32BE(0) !== 0x7f454c46 || elf[4] !== 2) return []
  const start = Number(elf.readBigUInt64LE(32))
  const size = elf.readUInt16LE(54)
  const count = elf.readUInt16LE(56)
  return Array.from({ length: count }, (_, i) => start + i * size).filter((at) => elf.readUInt32LE(at) === 1).map((at) => Number(elf.readBigUInt64LE(at + 48)))
}

function main() {
  const { values } = parseArgs({ options: { apk: { type: 'string' }, aapt2: { type: 'string', default: 'aapt2' } } })
  const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 256e6 })
  const manifest = parseTree(run(values.aapt2, 'dump', 'xmltree', '--file', 'AndroidManifest.xml', values.apk))
  const permissions = JSON.parse(readFileSync(new URL('android-permissions.json', import.meta.url), 'utf8'))
  const found = problems(manifest, permissions, { apiUrl: process.env.EXPO_PUBLIC_API_URL })

  // 16 KB memory pages: https://developer.android.com/guide/practices/page-sizes
  const dir = mkdtempSync(join(tmpdir(), 'sepia-apk-'))
  try {
    const libraries = run('unzip', '-Z1', values.apk).split('\n').filter((f) => /^lib\/(arm64-v8a|x86_64)\/.*\.so$/.test(f))
    if (!libraries.length) found.push('has no 64-bit libraries, which cannot be right')
    run('unzip', '-q', values.apk, 'lib/*', '-d', dir)
    for (const f of libraries) if (loadAlignments(readFileSync(join(dir, f))).some((a) => a < 0x4000)) found.push(`${f} is not built for 16 KB memory pages`)
    console.log(`${libraries.length} native libraries`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  console.log(`Permissions:\n${all(manifest, 'uses-permission').map((p) => `  ${p.attrs.name}`).sort().join('\n')}`)
  if (!found.length) return console.log('The app is what we say it is.')
  console.error(`\nThe app\n${found.map((f) => `  - ${f}`).join('\n')}`)
  process.exitCode = 1
}

if (process.argv[1] && import.meta.filename === process.argv[1]) main()
