// The waitlist while sign-ups are closed (docs/deploy.md "Waitlist"). The register screen shows this form instead of
// creating an account when the API says sign-ups are closed (GET /api/waitlist/status -> { open: false }) or the build
// says so (EXPO_PUBLIC_WAITLIST=true). Sign-in for existing accounts is untouched.
//
// Mock mode keeps sign-ups open unless asked: EXPO_PUBLIC_WAITLIST=true, or `?waitlist=on` on web.

import { useRef, useState, type ComponentRef } from 'react'
import { View, type TextInput } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useQuery } from '@tanstack/react-query'
import { WAITLIST_ROUTES, WaitlistInput, type WaitlistPlan, type WaitlistStatus } from '@sepia/contracts'
import { Button, Field } from '../components/ui'
import { Text } from '../components/Text'
import { config } from '../lib/config'
import { haptics } from '../lib/haptics'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'

const flag = process.env.EXPO_PUBLIC_WAITLIST
const forced = flag === '1' || flag === 'true' || (config.mock && typeof globalThis.location?.search === 'string' && globalThis.location.search.includes('waitlist=on'))

const path = (name: keyof typeof WAITLIST_ROUTES) => WAITLIST_ROUTES[name].split(' ')[1]!

async function fetchStatus(): Promise<WaitlistStatus> {
  if (config.mock) return { open: true }
  const res = await fetch(config.apiUrl + path('waitlistStatus'), { headers: { accept: 'application/json' }, credentials: 'omit' })
  if (!res.ok) throw new Error(`waitlist status ${res.status}`)
  return (await res.json()) as WaitlistStatus
}

async function join(input: WaitlistInput): Promise<void> {
  if (config.mock) {
    await new Promise((r) => setTimeout(r, 400))
    return
  }
  let res: Response
  try {
    res = await fetch(config.apiUrl + path('joinWaitlist'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, credentials: 'omit', body: JSON.stringify(input) })
  } catch {
    throw new Error("Can't reach Sepia right now. Check your connection and try again.")
  }
  if (res.status === 429) throw new Error('Too many sign-ups from this network. Try again in a little while.')
  if (res.status === 400) throw new Error('That email address doesn’t look right.')
  if (!res.ok) throw new Error('Something went wrong on our side. Try again in a minute.')
}

/**
 * closed: show the waitlist. null while the API is asked (the screen waits rather than flash the wrong form). If the
 * API cannot be reached the normal form shows: the API refuses new accounts itself when sign-ups are closed.
 */
export function useWaitlistClosed(): boolean | null {
  const q = useQuery({ queryKey: ['waitlist-status'], queryFn: fetchStatus, enabled: !forced, staleTime: 60_000, retry: 1 })
  if (forced) return true
  if (q.isPending) return null
  return q.data ? !q.data.open : false
}

const validEmail = (s: string) => WaitlistInput.safeParse({ email: s }).success

export function WaitlistForm({ plan, onSignIn }: { plan?: WaitlistPlan | null; onSignIn?: () => void }) {
  const { c } = useTheme()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const valid = validEmail(email)

  const submit = async () => {
    if (!valid || busy) return
    setBusy(true)
    setError(null)
    try {
      await join({ email: email.trim(), source: 'app-register', ...(plan ? { plan } : {}) })
      setDone(true)
      haptics.success()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Try again.')
      input.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <View style={{ gap: space.lg }} aria-live="polite" role="status">
        <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
          <View style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: c.sunken, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="checkmark" size={20} color={c.ink} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="headline">You’re on the list.</Text>
            <Text tone="muted" variant="callout">
              We’ll email <Text variant="callout" style={{ fontWeight: '600' }}>{email.trim()}</Text> once, when it’s your turn.
            </Text>
          </View>
        </View>
        <Text tone="faint" variant="caption">
          Nothing else: no newsletter, and your address is never sent to brokers.
        </Text>
      </View>
    )
  }

  return (
    <View style={{ gap: space.lg }}>
      <Field
        ref={input}
        label="Email"
        value={email}
        onChangeText={setEmail}
        onSubmitEditing={() => void submit()}
        placeholder="you@example.com"
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        textContentType="emailAddress"
        autoCorrect={false}
        returnKeyType="send"
        error={error}
        help="Sepia opens to new people in early 2027. We’ll email you once, when it’s your turn."
      />
      <Button label="Join the waitlist" size="lg" disabled={!valid} loading={busy} onPress={() => void submit()} />
      {onSignIn ? (
        <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <Text tone="muted" variant="callout">
            Already have an account?
          </Text>
          <Button label="Sign in" variant="ghost" size="sm" onPress={onSignIn} />
        </View>
      ) : null}
    </View>
  )
}
