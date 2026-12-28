#!/usr/bin/env node
// Walks the Android app on a running emulator the way a person would: signs up, reads the emailed link, sets removal up,
// looks around, goes back with the button and the gesture, and signs out. Every step waits for what a person would see
// and saves a screenshot. It ends with an error, a screenshot and what was on the screen when something is missing.
//
//   node apps/app/scripts/android-flow.mjs --code <access code> [--shots DIR] [--mail http://127.0.0.1:8025]
//
// Needs adb with one device, the app installed, and `pnpm --filter @sepia/api local-stack` (it prints the code), with
// `adb reverse tcp:<port> tcp:<port>` so that "localhost" on the phone is this computer. No test framework: adb, and
// Android's own uiautomator, which says what is on the screen. Everybody in here is made up.

import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'

/** The biggest plan, which the walk's code gives: read from the plan itself. */
const MAX_PEOPLE = Number(/maxPeople: (\d+)/.exec(readFileSync(new URL('../../../packages/core/src/plan.ts', import.meta.url), 'utf8'))[1])

const APP = 'com.sepiaprivacy.app'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── what is on the screen ──

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unescapeXml = (s) => s.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/gi, (_, dec, hex, name) => (name ? ENTITIES[name] : String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16))))

/** uiautomator's XML as a list: the words and the label of each view, and where it is. */
export function parseScreen(xml) {
  return [...xml.matchAll(/<node\b([^>]*)>/g)].map(([, attrs]) => {
    const a = Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, unescapeXml(v)]))
    const [left = 0, top = 0, right = 0, bottom = 0] = (a.bounds?.match(/-?\d+/g) ?? []).map(Number)
    return { text: a.text ?? '', label: a['content-desc'] ?? '', type: a.class ?? '', app: a.package ?? '', clickable: a.clickable === 'true', enabled: a.enabled !== 'false', left, top, right, bottom }
  })
}

const norm = (s) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()

/**
 * The view a person means by these words: its whole text or label, or with `starts` only how it begins. Buttons are
 * drawn in capitals, so case does not count. What can be pressed goes before what only says the same.
 */
export function findView(views, words, { starts = false, field = false } = {}) {
  const want = norm(words)
  const says = (s) => (starts ? norm(s).startsWith(want) : norm(s) === want)
  const hits = views.filter((v) => v.right > v.left && v.bottom > v.top && (says(v.text) || says(v.label)) && (!field || /EditText/.test(v.type)))
  return hits.find((v) => v.clickable) ?? hits[0] ?? null
}

/**
 * Android's own "… isn't responding" box about some other app, which a slow emulator shows for its home screen: the
 * button that puts it away. About Sepia itself it is a failure, and says so.
 */
export function strangersFreeze(views) {
  const title = views.map((v) => norm(v.text)).find((t) => t.endsWith("isn't responding"))
  if (!title) return null
  if (title.startsWith('sepia')) throw new Error('Android says that Sepia Privacy is not responding')
  return findView(views, 'Wait')
}

/** For `adb shell input text`: a space is %s, and the phone's shell must not read the rest. */
export const typed = (text) => `'${text.replaceAll('%', '\\%').replaceAll(' ', '%s').replaceAll("'", `'\\''`)}'`

/** What the link in the email the app asked for carries: its one-time token, and the app's own value (src/auth/memory.ts). */
export function linkFrom(mail) {
  return mail.match(/\/auth\/open\?(token=[\w%.~-]+(?:&ask=\w+)?)/)?.[1] ?? null
}

/** The top edge of the keyboard, from `dumpsys window InputMethod`: the part of its window that takes touches. */
export const keyboardTop = (dump) => {
  const tops = [...dump.matchAll(/touchable region=SkRegion\(\((-?\d+),(-?\d+),(-?\d+),(-?\d+)\)/g)].map((m) => Number(m[2])).filter((top) => top > 0)
  return tops.length ? Math.min(...tops) : null
}

/**
 * Is the keyboard on the screen, from `dumpsys input_method`? With a hardware keyboard, which emulators have, Android can
 * call it shown while only the black strip with the three buttons is drawn: that is not a keyboard, and proves nothing.
 */
export const keyboardShown = (dump) => /mInputShown=true/.test(dump) && !/mIsInputViewShown=false/.test(dump)

/** The app in front, from `dumpsys activity activities`. */
export const appInFront = (dump) => dump.match(/(?:topResumedActivity|mResumedActivity|ResumedActivity)\s*[=:]\s*ActivityRecord\{\S+ \S+ ([\w.]+)\//)?.[1] ?? null

// ── the phone ──

/** Android's three buttons are 48 dp high: a twentieth of this phone's screen. */
const ABOVE_BUTTONS = 0.94

export class Phone {
  constructor(shots) {
    this.shots = shots
    this.n = 0
    this.boxes = 0
    mkdirSync(shots, { recursive: true })
  }
  adb(...args) {
    return execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
  }
  sh(command) {
    return this.adb('shell', command)
  }
  /** uiautomator gives up when the screen does not hold still for a moment, so it gets a few tries. */
  async screen() {
    for (let i = 0; ; i++) {
      try {
        this.sh('rm -f /sdcard/sepia-ui.xml; uiautomator dump /sdcard/sepia-ui.xml >/dev/null 2>&1; test -s /sdcard/sepia-ui.xml')
        const views = parseScreen(this.sh('cat /sdcard/sepia-ui.xml'))
        const wait = strangersFreeze(views)
        if (!wait) return views
        console.log("  puts away a box about another app that isn't responding")
        this.sh(`input tap ${(wait.left + wait.right) >> 1} ${(wait.top + wait.bottom) >> 1}`)
        i = -1
        if (++this.boxes > 20) throw new Error("Another app on the phone keeps saying that it isn't responding")
        await sleep(1000)
      } catch (e) {
        if (i >= 5 || /responding/.test(e.message)) throw e
        await sleep(1000)
      }
    }
  }
  async look(words, { scroll = false, seconds = scroll ? 90 : 40, ...how } = {}) {
    const until = Date.now() + seconds * 1000
    let before = ''
    let down = true
    for (;;) {
      const views = await this.screen()
      const v = findView(views, words, how)
      if (v) return v
      if (Date.now() > until) throw new Error(`"${words}" is not on the screen after ${seconds} s`)
      if (scroll) {
        // Nothing moved since the last look: that was the end of the page, so look the other way.
        const now = JSON.stringify(views)
        if (now === before) down = !down
        before = now
        await this.scroll(down)
      } else await sleep(500)
    }
  }
  async see(words, how) {
    await this.look(words, how)
    console.log(`  sees "${words}"`)
  }
  async gone(words, seconds = 40) {
    const until = Date.now() + seconds * 1000
    while (findView(await this.screen(), words)) if (Date.now() > until) throw new Error(`"${words}" is still on the screen after ${seconds} s`)
  }
  size() {
    const [w, h] = this.sh('wm size').match(/(\d+)x(\d+)/).slice(1).map(Number)
    return { w, h }
  }
  async scroll(down = true) {
    const { w } = this.size()
    const h = this.bottom() // a finger on the keyboard scrolls nothing
    const [from, to] = down ? [0.62, 0.32] : [0.32, 0.62]
    this.sh(`input swipe ${w >> 1} ${Math.round(h * from)} ${w >> 1} ${Math.round(h * to)} 400`)
    await sleep(700)
  }
  /** Where what a person can see and press ends: at the keyboard, or at the foot of the screen. */
  bottom() {
    const { h } = this.size()
    return this.keyboardOpen() ? (keyboardTop(this.sh('dumpsys window InputMethod')) ?? h * 0.6) : h
  }
  /**
   * Presses it once it stands still: a page that slides in moves under the finger. uiautomator also lists what is behind
   * the keyboard, where a tap would type a letter. Then the keyboard is closed first, or with `aboveKeyboard`, for a
   * button that must never be covered, it is an error.
   */
  async tap(words, { aboveKeyboard = false, clears = 0, ...how } = {}) {
    let v = await this.look(words, how)
    for (let i = 0; i < 8; i++) {
      await sleep(250)
      const again = findView(await this.screen(), words, how)
      if (again && again.top === v.top && again.left === v.left && again.enabled) break
      v = again ?? (await this.look(words, how))
    }
    const top = this.keyboardOpen() ? this.bottom() : Infinity
    if (aboveKeyboard && top === Infinity) throw new Error(`The keyboard is closed, so "${words}" proves nothing`)
    if ((v.top + v.bottom) / 2 > top) {
      if (aboveKeyboard) throw new Error(`The keyboard covers "${words}" (the keyboard starts at ${top}, it is at ${v.top} to ${v.bottom})`)
      await this.hideKeyboard()
      return this.tap(words, how)
    }
    // The page goes on behind Android's own buttons, and uiautomator lists what is there: a tap would leave the app. Scroll it clear.
    if (how.scroll && clears < 3 && top === Infinity && (v.top + v.bottom) / 2 > this.size().h * ABOVE_BUTTONS) {
      await this.scroll()
      return this.tap(words, { ...how, clears: clears + 1 })
    }
    this.sh(`input tap ${(v.left + v.right) >> 1} ${(v.top + v.bottom) >> 1}`)
    console.log(`  taps "${words}"`)
  }
  async type(label, text, how = {}) {
    const read = async () => findView(await this.screen(), label, { field: true })
    await this.tap(label, { ...how, field: true })
    await this.keyboard(true)
    this.sh(`input text ${typed(text)}`)
    let got
    for (let i = 0; i < 10; i++) if ((got = await read())?.text === text) break
    if (got?.text !== text) throw new Error(`Typed "${text}" into "${label}" and it says "${got?.text}"`)
    writeFileSync(join(this.shots, 'keyboard.txt'), `${this.sh('dumpsys window InputMethod')}\n${this.sh('dumpsys input_method')}`)
    // Somebody who types must see what they type.
    await this.keyboard(true)
    const top = this.bottom()
    if (got.bottom > top) throw new Error(`The keyboard covers the field "${label}" (the keyboard starts at ${top}, it is at ${got.top} to ${got.bottom})`)
    console.log(`  types into "${label}"`)
  }
  keyboardOpen() {
    return keyboardShown(this.sh('dumpsys input_method'))
  }
  async keyboard(open) {
    for (let i = 0; i < 20; i++) {
      if (this.keyboardOpen() === open) return
      await sleep(500)
    }
    throw new Error(open ? 'The keyboard did not open' : 'The keyboard did not close')
  }
  async hideKeyboard() {
    if (!this.keyboardOpen()) return
    this.sh('input keyevent KEYCODE_BACK')
    await this.keyboard(false)
  }
  async back() {
    this.sh('input keyevent KEYCODE_BACK')
    console.log('  presses back')
    await sleep(800)
  }
  /** From the left edge, held for a moment like a person who looks where it leads. */
  async swipeBack() {
    const { w, h } = this.size()
    this.sh(`input swipe 1 ${h >> 1} ${Math.round(w * 0.6)} ${h >> 1} 500`)
    console.log('  swipes back')
    await sleep(800)
  }
  open(url) {
    this.sh(`am start -W -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d '${url}' ${APP}`)
    console.log(`  opens ${url.replace(/token=.*/, 'token=…')}`)
  }
  start() {
    this.sh(`am start -W -n ${APP}/.MainActivity`)
  }
  /** Right after it is installed a slow emulator may not know the app yet. An app that never starts is still an error. */
  async firstStart(tries = 15) {
    for (;;) {
      try {
        return this.start()
      } catch (e) {
        if (--tries <= 0) throw e
        console.log('  Android does not start the app yet')
        await sleep(2000)
      }
    }
  }
  stop() {
    this.sh(`am force-stop ${APP}`)
  }
  async inFront(app, seconds = 30) {
    const until = Date.now() + seconds * 1000
    for (;;) {
      const now = appInFront(this.sh('dumpsys activity activities'))
      if (app === APP ? now === APP : now && now !== APP) return console.log(`  ${now} is in front`)
      if (Date.now() > until) throw new Error(`${now} is in front, not ${app}`)
      await sleep(500)
    }
  }
  /** How this phone is steered: `threebutton` or `gestural`. */
  async navigation(kind) {
    this.sh(`cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.${kind}`)
    await sleep(3000)
  }
  /** "Remove animations" in the phone's settings. An app reads it when it starts. */
  async animations(on) {
    for (const what of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) this.sh(`settings put global ${what} ${on ? 1 : 0}`)
  }
  /** "Font size" in the phone's settings. Android starts the page again for it, and the app opens on Home. */
  async fontScale(scale) {
    this.sh(`settings put system font_scale ${scale}`)
    await sleep(3000)
    this.start()
  }
  shot(name) {
    const file = join(this.shots, `${String(++this.n).padStart(2, '0')}-${name}.png`)
    writeFileSync(file, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64e6, timeout: 60_000 }))
    console.log(`  [${file}]`)
  }
}

// ── the walk ──

/** Mailpit's newest email to this address. */
async function emailedLink(mail, address) {
  for (let i = 0; i < 30; i++) {
    const { messages } = await (await fetch(`${mail}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`)).json()
    if (messages?.length) {
      const token = linkFrom((await (await fetch(`${mail}/api/v1/message/${messages[0].ID}`)).json()).Text)
      if (token) return token
    }
    await sleep(1000)
  }
  throw new Error('No sign-in email arrived')
}

const step = (name) => console.log(`\n${name}`)
const NAME = 'Casey Example Rivera'

/** @param phone anything with the methods of Phone. */
export async function walk(phone, { code, mail, email = `casey-${Date.now()}@example.com` }) {
  step('Create an account, with a code')
  await phone.see('Create my account', { seconds: 120 })
  phone.shot('register')
  await phone.tap('I have a code', { scroll: true })
  await phone.type('Access code', code)
  await phone.type('Email', email, { scroll: true })
  phone.shot('register-keyboard')
  await phone.hideKeyboard()
  await phone.tap('Create my account', { scroll: true })
  await phone.see('Check your inbox.', { starts: true })
  phone.shot('check-your-inbox')
  await phone.back()
  await phone.see('Email', { field: true })
  await phone.tap('Create my account', { scroll: true })
  await phone.see('Check your inbox.', { starts: true })

  step('Sign in with the emailed link')
  phone.open(`sepiaprivacy:///auth/open?${await emailedLink(mail, email)}`)
  await phone.see("Let's begin", { seconds: 60 })
  phone.shot('welcome')

  step('Name and place')
  await phone.tap("Let's begin")
  await phone.type('Full legal name', NAME)
  phone.shot('name-keyboard')
  await phone.tap('Continue', { aboveKeyboard: true })
  await phone.see('Where do you live?', { starts: true })
  await phone.back()
  await phone.see('Full legal name', { field: true })
  await phone.tap('Continue')
  await phone.type('Search', 'Calif', { scroll: true })
  phone.shot('place-keyboard')
  await phone.tap('California', { starts: true, scroll: true })
  await phone.see('Change the place, now California')
  phone.shot('place')
  await phone.type('City (optional)', 'Fresno', { scroll: true })
  phone.shot('city-keyboard')
  await phone.tap('Start the free audit', { aboveKeyboard: true })

  step('The free audit')
  await phone.see('Have Sepia remove them', { seconds: 90 })
  phone.shot('audit')
  await phone.tap('Have Sepia remove them', { scroll: true })
  await phone.see('Set it up')
  phone.shot('agent') // on ink: light buttons
  await phone.tap('Set it up', { scroll: true })
  await phone.see(`Sepia Privacy for ${MAX_PEOPLE} people is on.`, { seconds: 60 })
  phone.shot('plan')
  await phone.tap('Choose what letters say', { scroll: true })

  step('Emails, details, signature')
  await phone.tap(`List ${email}`, { scroll: true })
  await phone.see('Leave out of letters', { scroll: true })
  phone.shot('emails')
  await phone.tap('Continue', { scroll: true })
  await phone.type('Birth year', '1985', { scroll: true })
  await phone.type('Phone numbers', '5105550142', { scroll: true }) // the last field of a long page
  phone.shot('details-keyboard')
  await phone.hideKeyboard()
  await phone.tap('Save and continue', { scroll: true })
  await phone.see('Let your agent act for you.')
  await phone.type('Type your full legal name to sign', NAME, { scroll: true, seconds: 120 }) // under a long text
  phone.shot('sign-keyboard')
  await phone.tap('I have read this authorization and I sign it electronically.', { starts: true, scroll: true })
  await phone.tap('Sign authorization', { scroll: true })

  step('First letters')
  await phone.tap('Show me the first letter', { scroll: true, seconds: 90 })
  await phone.see("Here's your first letter", { starts: true })
  phone.shot('letter')
  await phone.tap('Looks good', { scroll: true })
  await phone.see('Approve and send', { starts: true, scroll: true })
  phone.shot('approve')
  await phone.tap('Approve and send', { starts: true, scroll: true })
  await phone.see('How you hear from Sepia.')
  await phone.see('At the right pace.', { starts: true, scroll: true })
  phone.shot('how-you-hear')
  await phone.tap('One daily note.', { starts: true, scroll: true })
  await phone.see('Keep emails discreet', { scroll: true })
  phone.shot('how-often')
  await phone.tap('Continue', { scroll: true })
  await phone.see('Open my dashboard', { scroll: true })
  phone.shot('all-set')
  await phone.tap('Add the others', { scroll: true }) // what a code for several people offers
  await phone.see('Household name', { field: true })
  phone.shot('people')
  await phone.hideKeyboard()
  await phone.back() // nothing is before this page: Home, not out of the app
  await phone.see('Hi, Casey', { seconds: 60 })
  phone.shot('home')

  step('The listings, with screenshots that need the session')
  await phone.tap('People-search sites.', { starts: true, scroll: true })
  await phone.see('The listing as we found it on', { starts: true, scroll: true, seconds: 90 })
  await sleep(2000)
  phone.shot('listings')
  await phone.back()
  await phone.see('Hi, Casey', { scroll: true })

  step('Around the app, and back')
  await phone.tap('Requests')
  await phone.see('All, ', { starts: true })
  phone.shot('requests')
  await phone.back() // from another tab: Home first, then out of the app
  await phone.see('Hi, Casey', { scroll: true })
  await phone.inFront(APP)
  await phone.back()
  await phone.inFront('the home screen')
  phone.start()
  await phone.see('Progress')
  await phone.tap('Progress')
  await phone.see('20 of ', { starts: true, scroll: true, seconds: 90 }) // the first day's letters, counted by the API
  phone.shot('progress')
  await phone.see('Every message to you', { scroll: true })
  phone.shot('progress-messages')
  await phone.tap('Settings')
  await phone.tap('Help and contact', { starts: true, scroll: true, seconds: 90 })
  await phone.see('Back')
  phone.shot('help')

  step('A dialog closes with back, and the page under it stays')
  await phone.tap('The source code (MIT).', { starts: true, scroll: true })
  await phone.see('Open this page?') // never answered: nothing outside is opened
  phone.shot('dialog')
  await phone.back()
  await phone.gone('Open this page?')
  await phone.see('Back')
  await phone.back()
  await phone.see('Settings')

  step('The export is handed over to be shared')
  // Bluetooth is the one app of a bare emulator that takes a file, and Android opens a single one at once: its share sheet,
  // which a phone with more apps shows, is never seen here. Switched off, Bluetooth asks first and sends nothing. (Do not
  // disable the app itself: that restarts Android.)
  phone.sh('cmd bluetooth_manager disable')
  await phone.tap('Download my data', { scroll: true, seconds: 90 })
  await phone.inFront('the app that takes the file', 60)
  await sleep(2000)
  phone.shot('export-handed-over')
  await phone.back()
  await phone.inFront(APP)

  step('Dark, large type, and the back gesture')
  await phone.tap('Dark', { scroll: true, seconds: 90 })
  await sleep(1500) // nothing to read says so: the picture does
  phone.shot('settings-dark')
  await phone.navigation('gestural')
  await phone.fontScale(1.8)
  await phone.tap('Home', { seconds: 60 })
  phone.shot('home-dark-large')
  await phone.tap('Requests')
  await phone.see('All, ', { starts: true })
  phone.shot('requests-dark-large')
  await phone.fontScale(1)
  await phone.tap('Settings', { seconds: 60 })
  await phone.tap('Help and contact', { starts: true, scroll: true, seconds: 90 })
  await phone.see('Back')
  await phone.swipeBack()
  await phone.see('Settings')
  await phone.inFront(APP) // a home screen has a "Settings" too
  await phone.navigation('threebutton')
  await phone.see('Settings', { seconds: 60 })
  phone.shot('three-buttons-dark')

  step('A web address of ours opens the app')
  phone.open('https://app.sepiaprivacy.com/mailbox')
  await phone.see('Back')
  phone.shot('mailbox')

  step('Closed and opened again: still signed in. Then signed out')
  // All of the above ran without animations, as somebody has it who turned them off. The rest has them.
  await phone.animations(true)
  phone.stop()
  phone.start()
  await phone.see('Hi, Casey', { seconds: 90 })
  await phone.see('People-search sites.', { starts: true, scroll: true })
  phone.shot('home-animated')
  await phone.tap('Settings', { seconds: 90 })
  await phone.tap('Sign out', { scroll: true, seconds: 90 })
  await phone.see('Welcome back.', { starts: true, seconds: 60 })
  phone.shot('signed-out')
}

async function main() {
  const { values } = parseArgs({ options: { code: { type: 'string' }, shots: { type: 'string', default: 'shots' }, mail: { type: 'string', default: 'http://127.0.0.1:8025' } } })
  if (!values.code) throw new Error('--code is missing: local-stack prints one')
  const phone = new Phone(values.shots)
  // A slow emulator's own dialogs ("System UI isn't responding") would cover the app.
  phone.sh('settings put global hide_error_dialogs 1')
  // An emulator has a hardware keyboard, and Android then keeps the one on the screen away: "Use on-screen keyboard".
  phone.sh('settings put secure show_ime_with_hard_keyboard 1')
  // What Android does by itself once the domain names this app's key (docs/deploy.md); the key of a test build it never will.
  phone.sh(`pm set-app-links-user-selection --user 0 --package ${APP} true app.sepiaprivacy.com`)
  await phone.animations(false)
  await phone.navigation('threebutton')
  phone.adb('logcat', '-c')
  try {
    phone.stop()
    await phone.firstStart()
    await walk(phone, values)
  } catch (e) {
    phone.shot('FAILED')
    const said = (await phone.screen().catch(() => [])).map((v) => v.label || v.text).filter(Boolean)
    console.error(`\nFAILED: ${e.message}\nIn front: ${appInFront(phone.sh('dumpsys activity activities'))}\nOn the screen:\n  ${[...new Set(said)].join('\n  ')}`)
    process.exitCode = 1
  }
  writeFileSync(join(values.shots, 'logcat.txt'), phone.adb('logcat', '-d'))
  const crash = phone.adb('logcat', '-b', 'crash', '-d')
  if (crash.includes(APP)) {
    console.error(`\nThe app crashed on the way:\n${crash}`)
    process.exitCode = 1
  }
  if (!process.exitCode) console.log('\nAll of it worked.')
}

if (process.argv[1] && import.meta.filename === process.argv[1]) await main()
