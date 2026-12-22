// The waitlist while sign-ups are closed (docs/deploy.md "Waitlist"). The register screen shows this form instead of
// creating an account when the API says sign-ups are closed (GET /api/waitlist/status -> { open: false }) or the build
// says so (EXPO_PUBLIC_WAITLIST=true). Sign-in for existing accounts is untouched.
//
// Mock mode keeps sign-ups open unless asked: EXPO_PUBLIC_WAITLIST=true, or `?waitlist=on` on web.

import { useRef, useState, type ComponentRef } from 'react'
import { AccessibilityInfo, KeyboardAvoidingView, Platform, ScrollView, TextInput, View, type TextStyle } from 'react-native'
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQuery } from '@tanstack/react-query'
import { WAITLIST_ROUTES, WaitlistInput, type WaitlistPlan, type WaitlistStatus } from '@sepia/contracts'
import { LogoMark } from '../components/Logo'
import { Button } from '../components/ui'
import { Text } from '../components/Text'
import { config } from '../lib/config'
import { haptics } from '../lib/haptics'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { familyFor, night, space } from '../theme/tokens'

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

/**
 * The waitlist, as the shortest letter Sepia could send (the site's components/WaitlistForm.astro is the same letter):
 * the visitor signs with their email. Once it is sent, the whole letter turns to ink and confirms.
 */
export function WaitlistLetter({ plan, onSignIn }: { plan?: WaitlistPlan | null; onSignIn?: () => void }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const reduced = useReducedMotion()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [focused, setFocused] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const pad = wide ? 40 : space.xl
  const sheet = c.scheme === 'dark' ? c.surface : '#F7F5F0'
  const big = { fontSize: wide ? 44 : 31, lineHeight: wide ? 47 : 33, letterSpacing: wide ? -1.3 : -0.9 }

  const submit = async () => {
    if (busy) return
    if (!validEmail(email)) {
      setError('Enter a valid email address.')
      input.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    try {
      await join({ email: email.trim(), source: 'app-register', ...(plan ? { plan } : {}) })
      setDone(true)
      haptics.success()
      AccessibilityInfo.announceForAccessibility('You’re on the list.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Try again.')
      input.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: space.xl, paddingTop: insets.top + space.lg, paddingBottom: insets.bottom + space.xl, paddingHorizontal: space.md }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ width: '100%', maxWidth: 660, borderRadius: 6, overflow: 'hidden', borderWidth: 1, borderColor: c.line, backgroundColor: sheet }}>
          <View aria-hidden={done} importantForAccessibility={done ? 'no-hide-descendants' : 'auto'}>
            <View style={{ padding: pad, paddingBottom: pad + 4 }}>
              <View style={{ marginLeft: -7, alignSelf: 'flex-start' }}>
                <LogoMark size={34} />
              </View>
              <Text variant="display" style={[big, { marginTop: wide ? 52 : 36 }]}>
                <Text variant="display" tone="faint" style={big}>
                  To every company selling me:{'\n'}
                </Text>
                take me off the market.
              </Text>
              <View style={{ marginTop: wide ? 52 : 36, flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                <Text style={{ fontSize: 20, lineHeight: 26 }} aria-hidden>
                  Signed,
                </Text>
                <TextInput
                  ref={input}
                  value={email}
                  onChangeText={(v) => {
                    setEmail(v)
                    if (error) setError(null)
                  }}
                  onSubmitEditing={() => void submit()}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  editable={!done}
                  accessibilityLabel="Your email"
                  placeholder="your email"
                  placeholderTextColor={c.faint}
                  selectionColor={c.brand}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoComplete="email"
                  textContentType="emailAddress"
                  autoCorrect={false}
                  returnKeyType="send"
                  maxLength={254}
                  style={[
                    { flex: 1, minWidth: 0, height: 48, padding: 0, fontFamily: familyFor(400), fontSize: 20, color: c.ink, borderBottomWidth: focused ? 2 : 1, borderBottomColor: focused ? c.brand : c.ink },
                    Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null,
                  ]}
                />
              </View>
              {error ? (
                <Text variant="callout" role="alert" accessibilityLiveRegion="polite" style={{ marginTop: space.md }}>
                  {error}
                </Text>
              ) : null}
            </View>
            <PaletteOverride palette={night}>
              <Foot wide={wide} pad={pad} busy={busy} onPress={() => void submit()} />
            </PaletteOverride>
          </View>
          {done ? (
            <PaletteOverride palette={night}>
              <Done pad={pad} big={big} still={reduced} />
            </PaletteOverride>
          ) : null}
        </View>
        {onSignIn ? (
          <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <Text tone="muted" variant="callout">
              Already have an account?
            </Text>
            <Button label="Sign in" variant="ghost" onPress={onSignIn} />
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

function Foot({ wide, pad, busy, onPress }: { wide: boolean; pad: number; busy: boolean; onPress: () => void }) {
  const { c } = useTheme()
  return (
    <View style={{ backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.line, paddingHorizontal: pad, paddingVertical: space.xl, flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'stretch', gap: wide ? space.xxl : space.lg }}>
      <Text variant="callout" tone="muted" style={wide ? { flex: 1 } : undefined}>
        Sepia is not open yet. We plan to open in early 2027 and to email you once when sign-ups open. Your address goes to us, never to a broker.
      </Text>
      <Button label="Join the waitlist" loading={busy} onPress={onPress} />
    </View>
  )
}

function Done({ pad, big, still }: { pad: number; big: TextStyle; still: boolean }) {
  const { c } = useTheme()
  return (
    <Animated.View entering={still ? undefined : FadeIn.duration(420)} role="status" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: c.bg, padding: pad, justifyContent: 'space-between' }}>
      <View style={{ marginLeft: -7, alignSelf: 'flex-start' }}>
        <LogoMark size={34} />
      </View>
      <View style={{ gap: space.md }}>
        <Text variant="display" style={big}>
          You’re on the list.
        </Text>
        <Text variant="callout" tone="muted">
          We plan to send one email, when sign-ups open. Until then, nothing.
        </Text>
      </View>
    </Animated.View>
  )
}
