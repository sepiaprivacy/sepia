// Sign-up, sign-in and every step of setup are pages of one frame (apps/app/src/ink/Frame.tsx), and what stands on its
// ink says what it is. Read from the source, because no test here can draw a phone's screen.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isFramed } from '../apps/app/src/lib/bars'

const src = join(import.meta.dirname, '../apps/app/src')
const read = (p: string) => readFileSync(join(src, p), 'utf8')
const screens = readdirSync(join(src, 'onboarding/screens')).map((f) => `onboarding/screens/${f}`)

describe('one frame for sign-up and setup', () => {
  it('every step is a page of it, without a layout or a cartoon of its own', () => {
    for (const f of [...screens, 'onboarding/Flow.tsx', 'auth/AuthShell.tsx', 'auth/AuthForm.tsx']) expect(read(f), f).not.toMatch(/guide\/Sepia|<ScrollView|LogoLockup/)
    for (const f of screens) for (const step of read(f).match(/<Step\b[\s\S]{0,400}/g) ?? []) expect(step, f).toMatch(/scene=/)
  })
  it('Android draws its buttons for paper on every page of it, in the dark too, and the frame covers what is behind them', () => {
    // `shared` is an ordinary page, with a page of the frame only for its errors.
    const app = join(src, '../app')
    const framed = readdirSync(app, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx') && f !== 'shared.tsx' && /AuthShell'|AuthForm'|onboarding\/Flow'/.test(readFileSync(join(app, f), 'utf8')))
    expect(framed.length).toBeGreaterThan(6)
    for (const f of framed) expect(isFramed(f.split('/')[0]!.replace('.tsx', '')), f).toBe(true)
    expect(read('ink/Frame.tsx').match(/<UnderButtons \/>/g)).toHaveLength(2)
  })
  it('the picture is hidden from screen readers and stands still when motion is reduced', () => {
    for (const f of ['ink/InkArt.tsx', 'ink/InkArt.web.tsx']) {
      expect(read(f), f).toMatch(/aria-hidden/)
      expect(read(f), f).toContain('useReducedMotion()')
    }
    expect(read('ink/InkArt.tsx')).toContain('importantForAccessibility="no-hide-descendants"')
    expect(read('ink/stage.ts')).toContain('if (this.still) return this.draw')
  })
})

describe('what stands on the ink is true', () => {
  it('the frame itself says that records are made up, so that no page can forget to (ink.test.ts has the words)', () => {
    const frame = read('ink/Frame.tsx')
    expect(frame).toContain('label: read?.label ?? caption ?? undefined')
    // On a phone under the ink, for the picture that is really shown: also while somebody types, and at large text.
    expect(frame).toContain('const caption = tall ? captionOf(shown) : null')
    expect(frame).toMatch(/\{caption \? \(\s*<Text [^>]*>\s*\{caption\}/)
    // A label of a page's own takes its place only beside the person's own name, and says the same.
    for (const f of screens) for (const label of read(f).match(/label: MADE\w+[^,}]*/g) ?? []) expect(label.trim(), f).toBe('label: MADE_UP_BUT_YOURS(who.dep)')
    expect(read('ink/read.ts')).toContain('The other records are made up.`')
  })
  it('nothing that sets a measure of the page depends on how long the page is: it would never come to rest', () => {
    const frame = read('ink/Frame.tsx')
    for (const [use] of frame.matchAll(/\w+: \(?longer[^,}]*/g)) expect(use).toMatch(/^(borderTopColor|tabIndex): longer/)
  })
  it('is paper and ink also when the device asks for dark', () => {
    expect(read('ink/Frame.tsx')).toMatch(/export function Frame\(props: FrameProps\) \{\s*return \(\s*<OnPaper>/)
    expect(read('components/Input.tsx')).toContain('keyboardAppearance={c.scheme}')
    // A component that draws the frame stands outside it. If it reads a colour, the paper has to be around it as well.
    expect(read('onboarding/Flow.tsx')).toMatch(/return \(\s*\/\/[^\n]*\n\s*<OnPaper>/)
    expect(read('auth/AuthForm.tsx')).toMatch(/export function AuthForm\(props: AuthFormProps\) \{\s*\/\/[^\n]*\n\s*return \(\s*<OnPaper>/)
    for (const f of ['auth/callback', 'auth/open', 'email-confirmed', 'goodbye', 'invite', '+not-found', 'register', 'sign-in'].map((p) => `../app/${p}.tsx`)) expect(read(f), f).not.toContain('useTheme(')
    for (const f of ['auth/AuthShell.tsx', 'auth/ReviewKey.tsx', 'components/UpdateApp.tsx']) expect(read(f), f).not.toContain('useTheme(')
  })
  it('its numbers come from the server or the data, never from the code', () => {
    for (const f of screens) for (const value of read(f).match(/value: [^,}]+/g) ?? []) expect(value, f).toMatch(/^value: (searched$|String\(|`\$\{String\(hits\)$)/)
    expect(read('ink/read.ts')).toContain('String(LETTER_COUNTS[place])')
  })
})
