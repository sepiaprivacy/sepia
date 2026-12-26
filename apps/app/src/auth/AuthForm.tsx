import { useCallback, useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { AddEmailInput, MARKETING_CONSENT_WORDING } from '@sepia/contracts'
import { CodeInput } from '../billing/CodeField'
import { Disclosure } from '../components/Disclosure'
import { ArrowLink, Button, Checkbox, Field } from '../components/ui'
import { Text } from '../components/Text'
import { useBack } from '../lib/back'
import { config } from '../lib/config'
import { useDraft } from '../lib/drafts'
import { haptics } from '../lib/haptics'
import { NATIVE } from '../lib/platform'
import { openOwnPage, PRIVACY_URL, TERMS_URL } from '../lib/links'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { AuthShell } from './AuthShell'
import type { InkShape } from './InkField'
import { memory, type CodeOwner } from './memory'
import { ReviewKey } from './ReviewKey'
import { useSession } from './session'

const validEmail = (s: string) => AddEmailInput.safeParse({ address: s.trim() }).success

/**
 * Email magic link (and Google when configured), for both /register and /sign-in. Better Auth creates the account
 * on first sign-in, so the two differ only in copy. Draws its own frame (AuthShell), so that the heading says what to
 * do next once the link is on its way.
 */
export function AuthForm({ mode, next, onSwitchMode, title, lead, aside = 'facts', shape, code }: { mode: 'register' | 'signIn'; next?: string | null; onSwitchMode?: () => void; title: string; lead: string; aside?: ReactNode | 'facts'; shape?: InkShape; /** Sign-up only: offer to enter an access code. `open`: show the field at once. */ code?: { value: string; onChange: (v: string) => void; open: boolean } }) {
  const { c } = useTheme()
  const session = useSession()
  const [email, setEmail] = useDraft('sign-in-email')
  const [sent, setSent] = useState<string | null>(null)
  const [keyFor, setKeyFor] = useState<string | null>(null)
  const [busy, setBusy] = useState<'email' | 'google' | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Opt-in only: unticked until the person ticks it. Kept on the device until the account exists (SignupConsentSync).
  const [updates, setUpdates] = useState(false)
  const [codeOpen, setCodeOpen] = useState(!!code?.open || !!code?.value)
  const again = useCallback(() => setSent(null), [])
  // Android's back button on "Check your inbox" leads to the form, not out of the app.
  useBack(sent ? again : undefined)
  const valid = validEmail(email)
  /** What was chosen on this form waits on the device until the account exists (SignupConsentSync, CodeSync). */
  const remember = async (owner: CodeOwner) => {
    if (mode !== 'register' || !code) await memory.dropGoogleCode()
    if (mode !== 'register') return
    await memory.setSignupConsent(updates, MARKETING_CONSENT_WORDING.version)
    if (code) await memory.setCode(code.value.trim() ? { code: code.value, use: true } : null, owner)
  }

  const send = async () => {
    if (!valid) return setError('Enter a valid email address.')
    setBusy('email')
    setError(null)
    try {
      await remember({ email })
      if ((await session.sendMagicLink(email, { next })) === 'key') return setKeyFor(email.trim())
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
      await remember('google')
      await session.signInWithGoogle?.({ next })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not continue with Google.')
    } finally {
      setBusy(null)
    }
  }

  if (keyFor) return <ReviewKey email={keyFor} aside={aside} shape={shape} onBack={() => setKeyFor(null)} />

  if (sent) {
    return (
      <AuthShell
        aside={aside}
        shape={shape}
        title="Check your inbox."
        lead={
          <View style={{ gap: space.md }} aria-live="polite">
            <Text tone="muted" style={{ fontSize: 17, lineHeight: 25 }}>
              We sent a link to{' '}
              <Text style={{ fontSize: 17, lineHeight: 25, fontWeight: '500' }}>{sent}</Text>.
            </Text>
            <Text tone="muted">Open it on this device and you'll land right back here. The link works once and expires in 15 minutes.</Text>
            {/* An address our mail provider refuses gets the same answer as any other, so this is where it is said. */}
            <Text tone="muted">Nothing there after a few minutes? Check the address or use another one.</Text>
          </View>
        }
      >
        {config.mock && session.completeMockSignIn ? <Button label="Demo: open the link" size="lg" onPress={() => void session.completeMockSignIn?.(sent)} /> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          <Button label="Send it again" variant="secondary" loading={busy === 'email'} onPress={() => void send()} />
          <Button label="Use a different email" variant="ghost" onPress={again} />
        </View>
        {error ? (
          <Text variant="callout" tone="danger" role="alert">
            {error}
          </Text>
        ) : null}
      </AuthShell>
    )
  }

  return (
    <AuthShell title={title} lead={lead} aside={aside} shape={shape}>
      {session.signInWithGoogle ? (
        <>
          <Pressable
            role="button"
            accessibilityLabel="Continue with Google"
            disabled={!!busy}
            onPress={() => void google()}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
              minHeight: 52,
              ...(NATIVE ? { paddingHorizontal: 20, paddingVertical: space.sm } : null),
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
            <Text variant="micro" style={{ fontSize: 13, lineHeight: 17, letterSpacing: 0.13, ...(NATIVE ? { flexShrink: 1, textAlign: 'center' as const } : null) }}>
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
        onChangeText={(v) => {
          setEmail(v)
          if (error) setError(null)
        }}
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
      {!code ? null : codeOpen ? (
        <CodeInput value={code.value} onChange={code.onChange} onSubmit={() => void send()} />
      ) : (
        <ArrowLink label="I have a code" onPress={() => setCodeOpen(true)} />
      )}
      {mode === 'register' ? (
        <View style={{ gap: space.xs }}>
          <Checkbox checked={updates} onChange={setUpdates} label={MARKETING_CONSENT_WORDING.text}>
            <Text variant="callout">{MARKETING_CONSENT_WORDING.text}</Text>
          </Checkbox>
          <Disclosure field="productUpdates" />
        </View>
      ) : null}
      <Button label={mode === 'register' ? 'Create my account' : 'Email me a sign-in link'} size="lg" loading={busy === 'email'} onPress={() => void send()} />
      {mode === 'register' ? (
        <Text variant="caption" tone="muted">
          By continuing you agree to the{' '}
          <Text variant="caption" tone="ink" role="link" onPress={() => void openOwnPage(TERMS_URL)} style={{ textDecorationLine: 'underline' }}>
            Terms
          </Text>{' '}
          and{' '}
          <Text variant="caption" tone="ink" role="link" onPress={() => void openOwnPage(PRIVACY_URL)} style={{ textDecorationLine: 'underline' }}>
            Privacy Policy
          </Text>
          .
        </Text>
      ) : null}
      {onSwitchMode ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <Text tone="muted" variant="callout">
            {mode === 'register' ? 'Already have an account?' : 'New here?'}
          </Text>
          <Button label={mode === 'register' ? 'Sign in' : 'Create an account'} variant="ghost" onPress={onSwitchMode} />
        </View>
      ) : null}
    </AuthShell>
  )
}
