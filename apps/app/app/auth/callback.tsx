import { useEffect, useState } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { AuthShell } from '../../src/auth/AuthShell'
import { isSafePath, memory } from '../../src/auth/memory'
import { useSession } from '../../src/auth/session'
import { Button, Loading } from '../../src/components/ui'
import { OnPaper } from '../../src/ink/Frame'

/**
 * Where a sign-in that began in this browser lands (a link, or Google): it already holds the session cookie. Then on
 * to `?next=` (e.g. an invite), or the gate, which starts onboarding or opens the dashboard. In the phone app a link
 * opens /auth/open instead, and Google returns inside the app. A session is never taken from an address: anybody can
 * write a link, and one with a session in it would put this phone into the account of whoever wrote it.
 */
export default function AuthCallback() {
  const params = useLocalSearchParams<{ error?: string; next?: string }>()
  const session = useSession()
  // too_many_signups: the API's limit on new accounts from one network address in a day (apps/api/src/auth.ts). The
  // link itself was fine, so asking for another would only fail the same way.
  const tooMany = params.error === 'too_many_signups'
  const [failed, setFailed] = useState<string | null>(
    tooMany ? 'Try again tomorrow, or on another network.' : params.error ? 'That sign-in link has expired or was already used.' : null,
  )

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
      <AuthShell scene={tooMany ? { kind: 'globe' } : undefined} shape="torn" title={tooMany ? 'Too many new accounts' : 'You are not'} quiet={tooMany ? 'from this network today.' : 'signed in yet.'} lead={failed} footer={<Button label={tooMany ? 'Back to sign-in' : 'Send a new link'} size="lg" onPress={() => router.replace('/sign-in')} />} />
    )
  }
  return (
    <OnPaper>
      <Loading label="Signing you in" />
    </OnPaper>
  )
}
