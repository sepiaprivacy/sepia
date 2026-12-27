// Sign-up, sign-in and every step of setup are pages of one frame (apps/app/src/ink/Frame.tsx), and what stands on its
// ink says what it is. Read from the source, because no test here can draw a phone's screen.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = join(import.meta.dirname, '../apps/app/src')
const read = (p: string) => readFileSync(join(src, p), 'utf8')
const screens = readdirSync(join(src, 'onboarding/screens')).map((f) => `onboarding/screens/${f}`)

describe('one frame for sign-up and setup', () => {
  it('every step is a page of it, without a layout or a cartoon of its own', () => {
    for (const f of [...screens, 'onboarding/Flow.tsx', 'auth/AuthShell.tsx', 'auth/AuthForm.tsx']) expect(read(f), f).not.toMatch(/guide\/Sepia|<ScrollView|LogoLockup/)
    for (const f of screens) for (const step of read(f).match(/<Step\b[\s\S]{0,400}/g) ?? []) expect(step, f).toMatch(/scene=/)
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
  it('a page with made-up records says that they are', () => {
    expect(read('ink/read.ts')).toContain("MADE_UP = 'Every record here is made up.'")
    for (const [file, times] of [['auth/AuthForm.tsx', 1], ['onboarding/screens/Hook.tsx', 3], ['onboarding/screens/Plan.tsx', 1]] as const) expect(read(file).match(/label: [^}]*MADE_UP/g), file).toHaveLength(times)
    expect(read('onboarding/screens/Setup.tsx')).toContain("label: 'Every other record is made up.'")
  })
  it('its numbers come from the server or the data, never from the code', () => {
    for (const f of screens) for (const value of read(f).match(/value: [^,}]+/g) ?? []) expect(value, f).toMatch(/^value: (searched$|String\()/)
    expect(read('onboarding/screens/Finish.tsx')).toContain('String(LETTER_COMPANIES.length)')
  })
})
