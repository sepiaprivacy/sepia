import { useCallback, useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { AuthShell } from '../../src/auth/AuthShell'
import { appSignInURL, exchangeSignInToken, webSignInURL, type OpenedLink, type SignInFailure } from '../../src/auth/client'
import { isSafePath, memory } from '../../src/auth/memory'
import { useSession } from '../../src/auth/session'
import { Button, Loading } from '../../src/components/ui'
import { OnPaper } from '../../src/ink/Frame'

const FAILED: Record<SignInFailure, { title: string; quiet: string; lead: string; again: boolean }> = {
  expired: { title: 'You are not', quiet: 'signed in yet.', lead: 'That sign-in link has expired or was already used.', again: false },
  too_many: { title: 'Too many new accounts', quiet: 'from this network today.', lead: 'Try again tomorrow, or on another network.', again: false },
  offline: { title: 'You are not', quiet: 'signed in yet.', lead: "Can't reach Sepia. Check your connection and try again. Your link still works.", again: true },
}

/**
 * Where a sign-in link asked for in the phone app leads (apps/api/src/auth.ts signInLink): `?token=…&ask=…&next=…`.
 *
 * In the app the token is exchanged for a session here. At once when `ask` is the value this phone made for its own
 * request in the last quarter of an hour. Every other link asks first, also right after a request: a link somebody else
 * sent must not quietly put this phone into their account.
 * In a browser the page says where the link belongs, and offers to sign in here instead.
 */
export default function OpenSignIn() {
  const params = useLocalSearchParams<{ token?: string; next?: string; ask?: string }>()
  const link: OpenedLink = { token: params.token ?? '', next: params.next && isSafePath(params.next) ? params.next : null, ask: params.ask ?? null }
  // The next link starts over: it must not be answered by what was decided about the one before it.
  return Platform.OS === 'web' ? <InBrowser {...link} /> : <InApp key={`${link.token} ${link.ask}`} {...link} />
}

function InApp({ token, next, ask }: OpenedLink) {
  const session = useSession()
  const [state, setState] = useState<'reading' | 'ask' | 'busy' | SignInFailure>('reading')
  const signedIn = session.status === 'signedIn' || session.status === 'none'

  const go = useCallback(async () => {
    setState('busy')
    const failure = token ? await exchangeSignInToken(token) : 'expired'
    if (failure) setState(failure)
    else await memory.forgetLink()
  }, [token])

  useEffect(() => {
    if (session.status !== 'signedOut' || state !== 'reading') return
    void memory.isOwnLink(ask).then((own) => (own ? go() : setState('ask')))
  }, [session.status, state, go, ask])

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
      <AuthShell
        title="Sign in"
        quiet="on this phone?"
        lead="This link signs you in to the account it was sent to. If you did not ask for it, cancel."
        footer={
          <>
            <Button label="Sign in" size="lg" onPress={() => void go()} />
            <Button label="Cancel" size="lg" variant="secondary" onPress={() => router.replace('/')} />
          </>
        }
      />
    )
  }
  if (state === 'reading' || state === 'busy' || signedIn) {
    return (
      <OnPaper>
        <Loading label="Signing you in" />
      </OnPaper>
    )
  }
  const failed = FAILED[state]
  return (
    <AuthShell
      scene={state === 'too_many' ? { kind: 'globe' } : undefined}
      shape={state === 'offline' ? 'envelope' : 'torn'}
      title={failed.title}
      quiet={failed.quiet}
      lead={failed.lead}
      footer={<Button label={failed.again ? 'Try again' : state === 'too_many' ? 'Back to sign-in' : 'Send a new link'} size="lg" onPress={() => (failed.again ? void go() : router.replace('/sign-in'))} />}
    />
  )
}

function InBrowser(link: OpenedLink) {
  const { token, next } = link
  const agent = globalThis.navigator?.userAgent ?? ''
  const app = appSignInURL(link, agent)
  const iphone = /iPhone|iPad/.test(agent)
  const here = () => globalThis.location?.assign(webSignInURL(token, next))
  if (!token) {
    return (
      <AuthShell shape="torn" title={FAILED.expired.title} quiet={FAILED.expired.quiet} lead={FAILED.expired.lead} footer={<Button label="Send a new link" size="lg" onPress={() => router.replace('/sign-in')} />} />
    )
  }
  return (
    <AuthShell
      title="Finish"
      quiet="signing in."
      lead={`You asked for this link in the Sepia app. ${app ? 'It' : iphone ? 'To sign in there, tap the link in the email on this phone: it opens the app. The link' : 'To sign in there, open the email on your phone. The link'} works once, there or here.`}
      footer={
        <>
          {app ? <Button label="Open the app" size="lg" onPress={() => globalThis.location?.assign(app)} /> : null}
          <Button label="Continue in this browser" size="lg" variant={app ? 'secondary' : 'primary'} onPress={here} />
        </>
      }
    />
  )
}
