import { useEffect, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { router } from 'expo-router'
import { AddEmailInput } from '@brokerhub/contracts'
import { useSession } from '../src/auth/session'
import { Button, Card, Field } from '../src/components/ui'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Quill } from '../src/guide/Quill'
import { config } from '../src/lib/config'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

/** Returning customers: email magic link. New customers start in onboarding instead. */
export default function SignIn() {
  const { c } = useTheme()
  const session = useSession()
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const valid = AddEmailInput.safeParse({ address: email.trim() }).success

  useEffect(() => {
    if (session.status === 'signedIn' || session.status === 'none') router.replace('/')
  }, [session.status])

  const send = async () => {
    setBusy(true)
    setError(null)
    try {
      await session.sendMagicLink(email)
      setSent(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the link.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen width="column" contentStyle={{ paddingTop: space.xxl }}>
      <View style={{ alignItems: 'center' }}>
        <Quill pose={sent ? 'proud' : 'waving'} size={140} />
      </View>
      <Text variant="title" center>
        {sent ? 'Check your inbox' : 'Welcome back'}
      </Text>
      <Card style={{ gap: space.lg }}>
        {sent ? (
          <>
            <Text tone="muted">
              We sent a sign-in link to <Text variant="bodyStrong">{email.trim()}</Text>. Open it on this device to continue.
            </Text>
            <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
              <ActivityIndicator color={c.accent} />
              <Text tone="muted" variant="callout">
                Waiting for the link…
              </Text>
            </View>
            {config.mock && session.completeMockSignIn ? <Button label="Demo: open the link" icon="link" onPress={() => void session.completeMockSignIn?.(email)} /> : null}
            <Button label="Use a different email" variant="ghost" onPress={() => setSent(false)} />
          </>
        ) : (
          <>
            <Field label="Email" value={email} onChangeText={setEmail} onSubmitEditing={() => valid && void send()} placeholder="you@example.com" keyboardType="email-address" autoCapitalize="none" autoComplete="email" textContentType="emailAddress" autoCorrect={false} autoFocus error={error} />
            <Button label="Email me a sign-in link" size="lg" disabled={!valid} loading={busy} onPress={() => void send()} />
          </>
        )}
      </Card>
      <Button label="New here? Get started" variant="ghost" onPress={() => router.replace('/onboarding')} />
    </Screen>
  )
}
