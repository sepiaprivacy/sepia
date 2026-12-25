// The phone app shows an example of an alert before it asks for the permission. It has to be the one the server sends.

import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { PUSH_TEXT } from '../apps/api/src/push.ts'

it('the alert shown in setup is the real one, word for word', () => {
  const screen = readFileSync(new URL('../apps/app/src/onboarding/screens/Finish.tsx', import.meta.url), 'utf8')
  expect(screen).toContain(`title="${PUSH_TEXT.title}" body="${PUSH_TEXT.own}"`)
})
