// The scripts behind .github/workflows/mobile.yml. They run on an emulator in CI; what can be wrong without one is here:
// how they read Android's answers, and that a check says no when it should. adb is a stand-in.

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { appInFront, findView, keyboardShown, keyboardTop, parseScreen, Phone, linkFrom, strangersFreeze, typed } from '../apps/app/scripts/android-flow.mjs'
import { loadAlignments, parseTree, PLAY, problems } from '../apps/app/scripts/check-apk.mjs'

const permissions = JSON.parse(readFileSync(join(import.meta.dirname, '../apps/app/scripts/android-permissions.json'), 'utf8')) as Record<string, string>

const node = (a: Record<string, string>, inside = '') => `<node index="0" ${Object.entries({ text: '', class: 'android.view.ViewGroup', 'content-desc': '', clickable: 'false', enabled: 'true', ...a }).map(([k, v]) => `${k}="${v}"`).join(' ')}>${inside}</node>`
const screen = (...nodes: string[]) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes.join('')}</hierarchy>`

describe('what is on the screen', () => {
  const views = parseScreen(
    screen(
      node({ text: 'Requests', class: 'android.widget.TextView', bounds: '[42,200][400,280]' }),
      node({ 'content-desc': 'Requests', clickable: 'true', bounds: '[280,2200][540,2320]' }, node({ text: 'REQUESTS', class: 'android.widget.TextView', bounds: '[300,2230][520,2290]' })),
      node({ text: 'Don&#8217;t &amp; &quot;do&quot;', bounds: '[0,300][100,340]' }),
      node({ 'content-desc': 'Email', bounds: '[42,500][1038,540]' }),
      node({ 'content-desc': 'Email', text: 'you@example.com', class: 'android.widget.EditText', clickable: 'true', bounds: '[42,560][1038,700]' }),
      node({ text: 'Gone', bounds: '[0,0][0,0]' }),
    ),
  )

  it('is found by its words, whatever their case, and what can be pressed comes first', () => {
    expect(findView(views, 'Requests')).toMatchObject({ clickable: true, top: 2200 })
    expect(findView(views, `don't & "do"`)).toMatchObject({ top: 300 })
    expect(findView(views, 'Req')).toBeNull()
    expect(findView(views, 'Req', { starts: true })).not.toBeNull()
    expect(findView(views, 'Email', { field: true })).toMatchObject({ text: 'you@example.com' })
    expect(findView(views, 'Gone')).toBeNull()
  })

  it('types spaces and quotes as they are', () => {
    expect(typed("Casey O'Rivera")).toBe(`'Casey%sO'\\''Rivera'`)
  })

  it('knows the link, the app in front and where the keyboard starts', () => {
    expect(linkFrom('Open it:\nhttp://localhost:8081/auth/open?token=aB-1_2&ask=f00d&next=%2Finvite\n')).toBe('token=aB-1_2&ask=f00d')
    expect(linkFrom('https://example.com/?token=x')).toBeNull()
    expect(appInFront('  topResumedActivity=ActivityRecord{1f2e u0 com.sepiaprivacy.app/.MainActivity t12}')).toBe('com.sepiaprivacy.app')
    expect(appInFront('    mResumedActivity: ActivityRecord{1f2e u0 com.android.launcher3/.uioverrides.QuickstepLauncher t2}')).toBe('com.android.launcher3')
    expect(keyboardTop('    touchable region=SkRegion((0,1517,1080,2400))')).toBe(1517)
    expect(keyboardTop('nothing')).toBeNull()
  })

  it('takes a keyboard for one only when its keys are drawn, not the strip a hardware keyboard leaves', () => {
    expect(keyboardShown('  mInputShown=true\n  mIsInputViewShown=true')).toBe(true)
    expect(keyboardShown('  mInputShown=true\n  mIsInputViewShown=false')).toBe(false)
    expect(keyboardShown('  mInputShown=false')).toBe(false)
  })
})

describe('a tap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fake-adb-'))
  const log = join(dir, 'log')
  const keyboard = join(dir, 'keyboard')
  writeFileSync(
    join(dir, 'adb'),
    `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$*" in
  *'cat /sdcard'*) cat '${join(dir, 'screen')}' ;;
  *'dumpsys input_method'*) echo "mInputShown=$(cat '${keyboard}')" ;;
  *'dumpsys window InputMethod'*) echo 'touchable region=SkRegion((0,1500,1080,2400))' ;;
  *'wm size'*) echo 'Physical size: 1080x2400' ;;
  *KEYCODE_BACK*) echo false > '${keyboard}' ;;
esac
`,
  )
  chmodSync(join(dir, 'adb'), 0o755)
  vi.stubEnv('PATH', `${dir}:${process.env.PATH}`)
  const phone = new Phone(join(dir, 'shots'))
  const at = (top: number) => writeFileSync(join(dir, 'screen'), screen(node({ 'content-desc': 'Continue', clickable: 'true', bounds: `[40,${top}][1040,${top + 100}]` })))
  const said = () => readFileSync(log, 'utf8')
  afterEach(() => rmSync(log, { force: true }))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  vi.spyOn(console, 'log').mockImplementation(() => {})

  it('presses the middle of what is above the keyboard', async () => {
    writeFileSync(keyboard, 'true')
    at(1300)
    await phone.tap('Continue', { aboveKeyboard: true })
    expect(said()).toContain('input tap 540 1350')
    expect(said()).not.toContain('KEYCODE_BACK')
  })

  it('never types into the keyboard: it closes it first, or says that a button is covered', async () => {
    writeFileSync(keyboard, 'true')
    at(1900)
    await expect(phone.tap('Continue', { aboveKeyboard: true })).rejects.toThrow('The keyboard covers "Continue"')
    expect(said()).not.toContain('input tap')
    await phone.tap('Continue')
    expect(said().indexOf('KEYCODE_BACK')).toBeLessThan(said().indexOf('input tap 540 1950'))
  })

  it("scrolls a button out from behind Android's own before it presses it", async () => {
    writeFileSync(keyboard, 'false')
    at(2300)
    await phone.tap('Continue', { scroll: true })
    expect(said().match(/input swipe/g)).toHaveLength(3) // it does not move here: the end of the page, and then it is pressed
    expect(said().lastIndexOf('input swipe')).toBeLessThan(said().indexOf('input tap 540 2350'))
    rmSync(log)
    at(2100) // the tabs stand above them
    await phone.tap('Continue', { scroll: true })
    expect(said()).not.toContain('input swipe')
  })

  it('proves nothing about the keyboard while it is closed', async () => {
    writeFileSync(keyboard, 'false')
    at(1300)
    await expect(phone.tap('Continue', { aboveKeyboard: true })).rejects.toThrow('proves nothing')
  })

  it('types only into a field that stays in sight', async () => {
    writeFileSync(keyboard, 'true')
    const field = (top: number) => writeFileSync(join(dir, 'screen'), screen(node({ 'content-desc': 'Email', text: 'a@example.com', class: 'android.widget.EditText', clickable: 'true', bounds: `[40,${top}][1040,${top + 140}]` })))
    field(1300)
    await phone.type('Email', 'a@example.com')
    expect(said()).toContain("input text 'a@example.com'")
    field(1400) // its middle can be pressed, its lower edge is behind the keyboard
    await expect(phone.type('Email', 'a@example.com')).rejects.toThrow('The keyboard covers the field "Email"')
  })

  it('scrolls on the page, not on the keyboard', async () => {
    writeFileSync(keyboard, 'true')
    await phone.scroll()
    expect(said()).toContain('input swipe 540 930 540 480 400')
  })

  it('says what it did not find', async () => {
    at(1300)
    await expect(phone.look('Something else', { seconds: 0 })).rejects.toThrow('"Something else" is not on the screen')
  })
})

/** `aapt2 dump xmltree` of an app that is what we say, with changes. */
function dump(change: { application?: Record<string, string>; permissions?: string[]; sdk?: string; billing?: string; more?: string } = {}) {
  const A = 'http://schemas.android.com/apk/res/android'
  const application = { allowBackup: 'false', usesCleartextTraffic: 'false', enableOnBackInvokedCallback: 'true', dataExtractionRules: '@0x7f150001', fullBackupContent: '@0x7f150000', ...change.application }
  return `N: android=${A} (line=2)
  E: manifest (line=2)
    A: ${A}:versionCode(0x0101021b)=1
    A: package="com.sepiaprivacy.app" (Raw: "com.sepiaprivacy.app")
      E: uses-sdk (line=7)
        A: ${A}:minSdkVersion(0x0101020c)=24
        A: ${A}:targetSdkVersion(0x01010270)=${change.sdk ?? PLAY.targetSdk}
${(change.permissions ?? Object.keys(permissions)).map((p) => `      E: uses-permission (line=9)\n        A: ${A}:name(0x01010003)="${p}" (Raw: "${p}")`).join('\n')}
      E: application (line=40)
${Object.entries(application).map(([k, v]) => `        A: ${A}:${k}(0x01010280)=${v}`).join('\n')}
          E: meta-data (line=50)
            A: ${A}:name(0x01010003)="firebase_messaging_auto_init_enabled" (Raw: "firebase_messaging_auto_init_enabled")
            A: ${A}:value(0x01010024)=false
          E: meta-data (line=51)
            A: ${A}:name(0x01010003)="expo.modules.notifications.default_notification_icon" (Raw: "expo.modules.notifications.default_notification_icon")
            A: ${A}:resource(0x01010025)=@0x7f080090
          E: meta-data (line=52)
            A: ${A}:name(0x01010003)="com.google.android.play.billingclient.version" (Raw: "com.google.android.play.billingclient.version")
            A: ${A}:value(0x01010024)="${change.billing ?? '9.1.0'}" (Raw: "9.1.0")
          E: activity (line=60)
            A: ${A}:name(0x01010003)="com.sepiaprivacy.app.MainActivity" (Raw: "com.sepiaprivacy.app.MainActivity")
            A: ${A}:exported(0x01010010)=true
              E: intent-filter (line=70)
                A: ${A}:autoVerify(0x010104ee)=true
                  E: data (line=72)
                    A: ${A}:scheme(0x01010027)="https" (Raw: "https")
${change.more ?? ''}`
}
const check = (change?: Parameters<typeof dump>[0], apiUrl = 'https://api.sepiaprivacy.com') => problems(parseTree(dump(change)), permissions, { apiUrl })

describe('the check of a built app', () => {
  it('has nothing to say about the app we mean', () => {
    expect(check()).toEqual([])
  })

  it('stops at a permission nobody decided on, and at one that is gone', () => {
    expect(check({ permissions: [...Object.keys(permissions), 'android.permission.READ_CONTACTS'] })).toEqual([expect.stringContaining('android.permission.READ_CONTACTS')])
    expect(check({ permissions: Object.keys(permissions).slice(1) })).toEqual([expect.stringContaining(Object.keys(permissions)[0]!)])
  })

  it('stops at backups, unencrypted calls, a debuggable app, and versions Google Play turns away', () => {
    expect(check({ application: { allowBackup: 'true' } })).toEqual(['allows backups'])
    expect(check({ application: { usesCleartextTraffic: 'true' } })).toEqual(['allows unencrypted connections'])
    expect(check({ application: { debuggable: 'true' } })).toEqual(['can be debugged'])
    expect(check({ sdk: '35' })).toEqual([expect.stringContaining('Google Play asks for 36')])
    expect(check({ billing: '7.1.1' })).toEqual([expect.stringContaining('Play Billing 7.1.1')])
  })

  it('allows unencrypted calls in one case: an app built for the API on this computer', () => {
    expect(check({ application: { usesCleartextTraffic: 'true' } }, 'http://localhost:8797')).toEqual([])
    expect(check({}, 'http://localhost:8797')).toEqual(['cannot reach the local API it was built for'])
  })

  it('stops at a part of the app that other apps could start', () => {
    const service = '          E: service (line=90)\n            A: http://schemas.android.com/apk/res/android:name(0x01010003)="com.example.Open" (Raw: "com.example.Open")\n            A: http://schemas.android.com/apk/res/android:exported(0x01010010)=true'
    expect(check({ more: service })).toEqual(['lets other apps start com.example.Open'])
  })

  it('reads the page size a native library is built for', () => {
    const elf = (align: number) => {
      const b = Buffer.alloc(64 + 2 * 56)
      b.writeUInt32BE(0x7f454c46, 0)
      b[4] = 2
      b.writeBigUInt64LE(64n, 32)
      b.writeUInt16LE(56, 54)
      b.writeUInt16LE(2, 56)
      b.writeUInt32LE(1, 64) // PT_LOAD
      b.writeBigUInt64LE(BigInt(align), 64 + 48)
      b.writeUInt32LE(2, 64 + 56) // PT_DYNAMIC: not looked at
      return b
    }
    expect(loadAlignments(elf(0x4000))).toEqual([0x4000])
    expect(loadAlignments(elf(0x1000))).toEqual([0x1000])
  })
})

describe("Android's box about an app that isn't responding", () => {
  const view = (text: string, top: number) => ({ text, label: '', type: 'android.widget.Button', app: 'android', clickable: true, enabled: true, left: 70, top, right: 1010, bottom: top + 100 })
  it('is put away with Wait when it is about another app', () => {
    expect(strangersFreeze([view("Quickstep isn't responding", 1000), view('Close app', 1150), view('Wait', 1280)])?.top).toBe(1280)
  })
  it('is a failure when it is about Sepia, and nothing when there is no box', () => {
    expect(() => strangersFreeze([view('Sepia Privacy isn’t responding', 1000), view('Wait', 1280)])).toThrow(/Sepia Privacy is not responding/)
    expect(strangersFreeze([view('Create my account', 1000)])).toBeNull()
  })
})
