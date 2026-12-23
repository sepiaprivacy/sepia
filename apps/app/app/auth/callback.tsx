import { useEffect, useState } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { acceptCallbackCookie } from '../../src/auth/client'
import { AuthShell } from '../../src/auth/AuthShell'
import { isSafePath, memory } from '../../src/auth/memory'
import { useSession } from '../../src/auth/session'
import { Button, Loading } from '../../src/components/ui'

/**
 * Where the magic link (or Google) lands. On phones the API redirects to sepiaprivacy://auth/callback?cookie=… (Better
 * Auth's expo plugin); on web the browser already holds the session cookie. Then continue to `?next=` (e.g. an
 * invite), or the gate, which starts onboarding or opens the dashboard.
 */
export default function AuthCallback() {
  const params = useLocalSearchParams<{ cookie?: string; error?: string; next?: string }>()
  const session = useSession()
  // too_many_signups: the API's limit on new accounts from one network address in a day (apps/api/src/auth.ts). The
  // link itself was fine, so asking for another would only fail the same way.
  const tooMany = params.error === 'too_many_signups'
  const [failed, setFailed] = useState<string | null>(
    tooMany ? 'Too many new accounts were started from this network today. Try again tomorrow, or on another network.' : params.error ? 'That sign-in link has expired or was already used.' : null,
  )

  useEffect(() => {
    if (params.cookie) void acceptCallbackCookie(params.cookie).catch(() => setFailed('Could not finish signing in.'))
  }, [params.cookie])

  useEffect(() => {
    if (session.status !== 'signedIn' && session.status !== 'none') return
    const next = params.next && isSafePath(params.next) ? params.next : null
    if (next) {
      void memory.setReturnTo(null)
      router.replace(next as never)
    } else router.replace('/')
  }, [session.status, params.next])

  useEffect(() => {
    const t = setTimeout(() => {
      if (session.status === 'signedOut') setFailed((f) => f ?? 'That sign-in link has expired or was already used.')
    }, 6000)
    return () => clearTimeout(t)
  }, [session.status])

  if (failed) {
    return (
      <AuthShell title={tooMany ? 'No more new accounts today.' : 'You are not signed in yet.'} lead={failed}>
        <Button label={tooMany ? 'Back to sign-in' : 'Send a new link'} size="lg" onPress={() => router.replace('/sign-in')} style={{ alignSelf: 'flex-start' }} />
      </AuthShell>
    )
  }
  return <Loading label="Signing you in" />
}
