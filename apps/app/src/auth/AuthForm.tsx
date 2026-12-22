import { useState } from 'react'
import { ActivityIndicator, Linking, Pressable, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { AddEmailInput, MARKETING_CONSENT_WORDING } from '@sepia/contracts'
import { brand } from '@sepia/brand'
import { Disclosure } from '../components/Disclosure'
import { Button, Checkbox, Field } from '../components/ui'
import { Text } from '../components/Text'
import { config } from '../lib/config'
import { haptics } from '../lib/haptics'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { memory } from './memory'
import { useSession } from './session'

const validEmail = (s: string) => AddEmailInput.safeParse({ address: s.trim() }).success

/**
 * Email magic link (and Google when configured), for both /register and /sign-in. Better Auth creates the account
 * on first sign-in, so the two differ only in copy.
 */
export function AuthForm({ mode, next, onSwitchMode }: { mode: 'register' | 'signIn'; next?: string | null; onSwitchMode?: () => void }) {
  const { c } = useTheme()
  const session = useSession()
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const [busy, setBusy] = useState<'email' | 'google' | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Opt-in only: unticked until the person ticks it. Kept on the device until the account exists (SignupConsentSync).
  const [updates, setUpdates] = useState(false)
  const valid = validEmail(email)
  const rememberUpdates = () => (mode === 'register' ? memory.setSignupConsent(updates, MARKETING_CONSENT_WORDING.version) : Promise.resolve())

  const send = async () => {
    if (!valid) return
    setBusy('email')
    setError(null)
    try {
      await rememberUpdates()
      await session.sendMagicLink(email, { next })
      setSent(email.trim())
      haptics.success()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the link.')
    } finally {
      setBusy(null)
    }
  }

  const google = async () => {
    setBusy('google')
    setError(null)
    try {
      await rememberUpdates()
      await session.signInWithGoogle?.({ next })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not continue with Google.')
    } finally {
      setBusy(null)
    }
  }

  if (sent) {
    return (
      <View style={{ gap: space.lg }} aria-live="polite">
        <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
          <View style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: c.sunken, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="mail-unread-outline" size={20} color={c.ink} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="headline">Check your inbox</Text>
            <Text tone="muted" variant="callout">
              We sent a link to <Text variant="callout" style={{ fontWeight: '600' }}>{sent}</Text>.
            </Text>
          </View>
        </View>
        <Text tone="muted">Open it on this device and you'll land right back here. The link works once and expires in 15 minutes.</Text>
        <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
          <ActivityIndicator color={c.brand} />
          <Text tone="muted" variant="callout">
            Waiting for you to open the link…
          </Text>
        </View>
        {config.mock && session.completeMockSignIn ? <Button label="Demo: open the link" icon="link-outline" size="lg" onPress={() => void session.completeMockSignIn?.(sent)} /> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          <Button label="Resend" variant="secondary" size="sm" icon="refresh" loading={busy === 'email'} onPress={() => void send()} />
          <Button label="Use a different email" variant="ghost" size="sm" onPress={() => setSent(null)} />
        </View>
      </View>
    )
  }

  return (
    <View style={{ gap: space.lg }}>
      {session.signInWithGoogle ? (
        <>
          <Pressable
            role="button"
            accessibilityLabel="Continue with Google"
            disabled={!!busy}
            onPress={() => void google()}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
              minHeight: 52,
              borderRadius: radius.sm,
              backgroundColor: hovered || pressed ? c.sunken2 : c.sunken,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              opacity: busy && busy !== 'google' ? 0.5 : 1,
            })}
          >
            {busy === 'google' ? <ActivityIndicator color={c.ink} /> : <Ionicons name="logo-google" size={16} color={c.ink} />}
            <Text variant="micro" style={{ fontSize: 13, lineHeight: 17, letterSpacing: 0.13 }}>
              Continue with Google
            </Text>
          </Pressable>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }} aria-hidden>
            <View style={{ flex: 1, height: 1, backgroundColor: c.line }} />
            <Text variant="micro" tone="faint">
              or with email
            </Text>
            <View style={{ flex: 1, height: 1, backgroundColor: c.line }} />
          </View>
        </>
      ) : null}
      <Field
        label="Email"
        value={email}
        onChangeText={setEmail}
        onSubmitEditing={() => void send()}
        placeholder="you@example.com"
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        textContentType="emailAddress"
        autoCorrect={false}
        returnKeyType="send"
        error={error}
        help={mode === 'register' ? "No password. We'll email you a link that signs you in." : undefined}
      />
      {mode === 'register' ? (
        <View style={{ gap: space.xs }}>
          <Checkbox checked={updates} onChange={setUpdates} label={MARKETING_CONSENT_WORDING.text}>
            <Text variant="callout">{MARKETING_CONSENT_WORDING.text}</Text>
          </Checkbox>
          <Disclosure field="productUpdates" />
        </View>
      ) : null}
      <Button label={mode === 'register' ? 'Create my account' : 'Email me a sign-in link'} size="lg" disabled={!valid} loading={busy === 'email'} onPress={() => void send()} />
      {mode === 'register' ? (
        <Text variant="caption" tone="faint" center>
          By continuing you agree to the{' '}
          <Text variant="caption" tone="brand" role="link" onPress={() => void Linking.openURL(`https://${brand.domain}/terms`)} style={{ textDecorationLine: 'underline' }}>
            Terms
          </Text>{' '}
          and{' '}
          <Text variant="caption" tone="brand" role="link" onPress={() => void Linking.openURL(`https://${brand.domain}/privacy`)} style={{ textDecorationLine: 'underline' }}>
            Privacy Policy
          </Text>
          .
        </Text>
      ) : null}
      {onSwitchMode ? (
        <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <Text tone="muted" variant="callout">
            {mode === 'register' ? 'Already have an account?' : 'New to Sepia?'}
          </Text>
          <Button label={mode === 'register' ? 'Sign in' : 'Create an account'} variant="ghost" size="sm" onPress={onSwitchMode} />
        </View>
      ) : null}
    </View>
  )
}
