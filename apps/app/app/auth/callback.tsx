import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { acceptCallbackCookie } from '../../src/auth/client'
import { useSession } from '../../src/auth/session'
import { Button, Loading } from '../../src/components/ui'
import { Text } from '../../src/components/Text'
import { useTheme } from '../../src/theme/ThemeProvider'
import { space } from '../../src/theme/tokens'

/**
 * Where the magic link lands. On phones the API redirects to sepiaprivacy://auth/callback?cookie=… (Better Auth's expo
 * plugin); on web the browser already holds the session cookie. Either way, go back to the gate, which resumes
 * onboarding or opens the dashboard.
 */
export default function AuthCallback() {
  const { c } = useTheme()
  const params = useLocalSearchParams<{ cookie?: string; error?: string }>()
  const session = useSession()
  const [failed, setFailed] = useState<string | null>(params.error ? 'That sign-in link has expired or was already used.' : null)

  useEffect(() => {
    if (params.cookie) void acceptCallbackCookie(params.cookie).catch(() => setFailed('Could not finish signing in.'))
  }, [params.cookie])

  useEffect(() => {
    if (session.status === 'signedIn' || session.status === 'none') router.replace('/')
  }, [session.status])

  useEffect(() => {
    const t = setTimeout(() => {
      if (session.status === 'signedOut') setFailed((f) => f ?? 'That sign-in link has expired or was already used.')
    }, 6000)
    return () => clearTimeout(t)
  }, [session.status])

  if (failed) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.lg }}>
        <Text variant="headline" center>
          {failed}
        </Text>
        <Button label="Send a new link" onPress={() => router.replace('/sign-in')} />
      </View>
    )
  }
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Loading label="Signing you in" />
    </View>
  )
}
