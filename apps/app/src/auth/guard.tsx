import { useEffect, type ReactElement } from 'react'
import { View } from 'react-native'
import { Redirect, usePathname } from 'expo-router'
import { Loading } from '../components/ui'
import { needsSignIn } from '../lib/config'
import { memory } from './memory'
import { useSession } from './session'

/**
 * Registration comes first. For a protected route, returns what to render instead of it: a spinner while the session
 * loads, or a redirect to /register (or /sign-in when this device has signed in before). null = go ahead.
 * Self mode has no sign-in, so it always goes ahead.
 */
export function useAuthGate(): ReactElement | null {
  const session = useSession()
  const pathname = usePathname()
  const signedOut = needsSignIn && session.status === 'signedOut'
  useEffect(() => {
    // Come back here after signing in (deep links into /requests, /family, …).
    if (signedOut && pathname && pathname !== '/' && pathname !== '/home') void memory.setReturnTo(pathname)
  }, [signedOut, pathname])
  if (!needsSignIn) return null
  if (session.status === 'loading' || (signedOut && session.hasAccount === undefined)) {
    return (
      <View style={{ flex: 1 }}>
        <Loading />
      </View>
    )
  }
  if (signedOut) return <Redirect href={session.hasAccount ? '/sign-in' : '/register'} />
  return null
}

/** For /register and /sign-in: a signed-in visitor has nothing to do there. */
export function useRedirectIfSignedIn(): ReactElement | null {
  const session = useSession()
  if (!needsSignIn || session.status === 'signedIn' || session.status === 'none') return <Redirect href="/" />
  return null
}
