import { useCallback, useEffect, useState } from 'react'
import { Linking, Platform } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { AuthShell } from '../../src/auth/AuthShell'
import { appSignInURL, exchangeSignInToken, webSignInURL, type SignInFailure } from '../../src/auth/client'
import { isSafePath, memory } from '../../src/auth/memory'
import { useSession } from '../../src/auth/session'
import { Button, Loading } from '../../src/components/ui'

const FAILED: Record<SignInFailure, { title: string; lead: string; again: boolean }> = {
  expired: { title: 'You are not signed in yet.', lead: 'That sign-in link has expired or was already used.', again: false },
  too_many: { title: 'Too many new accounts from this network today.', lead: 'Try again tomorrow, or on another network.', again: false },
  offline: { title: 'You are not signed in yet.', lead: "Can't reach Sepia. Check your connection and try again. Your link still works.", again: true },
}

/**
 * Where a sign-in link asked for in the phone app leads (apps/api/src/auth.ts signInLink): `?token=…&next=…`.
 *
 * In the app the token is exchanged for a session here. At once when this phone asked for a link in the last quarter
 * of an hour. Otherwise after a tap: a link somebody else sent must not quietly put this phone into their account.
 * In a browser the page says where the link belongs, and offers to sign in here instead.
 */
export default function OpenSignIn() {
  const params = useLocalSearchParams<{ token?: string; next?: string }>()
  const token = params.token ?? ''
  const next = params.next && isSafePath(params.next) ? params.next : null
  return Platform.OS === 'web' ? <InBrowser token={token} next={next} /> : <InApp token={token} next={next} />
}

function InApp({ token, next }: { token: string; next: string | null }) {
  const session = useSession()
  const [state, setState] = useState<'reading' | 'ask' | 'busy' | SignInFailure>('reading')
  const signedIn = session.status === 'signedIn' || session.status === 'none'

  const go = useCallback(async () => {
    setState('busy')
    const failure = token ? await exchangeSignInToken(token) : 'expired'
    if (failure) setState(failure)
    else await memory.setLinkAsked(false)
  }, [token])

  useEffect(() => {
    if (session.status !== 'signedOut' || state !== 'reading') return
    void memory.linkAsked().then((asked) => (asked ? go() : setState('ask')))
  }, [session.status, state, go])

  useEffect(() => {
    if (!signedIn) return
    if (next) void memory.setReturnTo(null)
    // The page the link was asked for on is still under this one. Without it gone, Android's back button on Home led to
    // it, and it led straight back to Home: nobody could leave the app that way.
    if (router.canDismiss()) router.dismissAll()
    router.replace((next ?? '/') as never)
  }, [signedIn, next])

  if (state === 'ask') {
    return (
      <AuthShell title="Sign in on this phone?" lead="This link signs you in to the account it was sent to. If you did not ask for it, cancel.">
        <Button label="Sign in" size="lg" onPress={() => void go()} />
        <Button label="Cancel" size="lg" variant="secondary" onPress={() => router.replace('/')} />
      </AuthShell>
    )
  }
  if (state === 'reading' || state === 'busy' || signedIn) return <Loading label="Signing you in" />
  const failed = FAILED[state]
  return (
    <AuthShell shape="ring" title={failed.title} lead={failed.lead}>
      <Button label={failed.again ? 'Try again' : state === 'too_many' ? 'Back to sign-in' : 'Send a new link'} size="lg" onPress={() => (failed.again ? void go() : router.replace('/sign-in'))} style={{ alignSelf: 'flex-start' }} />
    </AuthShell>
  )
}

function InBrowser({ token, next }: { token: string; next: string | null }) {
  const phone = /iPhone|iPad|Android/.test(globalThis.navigator?.userAgent ?? '')
  const here = () => globalThis.location?.assign(webSignInURL(token, next))
  if (!token) {
    return (
      <AuthShell shape="ring" title={FAILED.expired.title} lead={FAILED.expired.lead}>
        <Button label="Send a new link" size="lg" onPress={() => router.replace('/sign-in')} style={{ alignSelf: 'flex-start' }} />
      </AuthShell>
    )
  }
  return (
    <AuthShell title="Finish signing in." lead={phone ? 'You asked for this link in the Sepia app. It works once, there or here.' : 'You asked for this link in the Sepia app. To sign in there, open the email on your phone. The link works once, there or here.'}>
      {phone ? <Button label="Open the app" size="lg" onPress={() => void Linking.openURL(appSignInURL(token, next))} /> : null}
      <Button label="Continue in this browser" size="lg" variant={phone ? 'secondary' : 'primary'} onPress={here} />
    </AuthShell>
  )
}
