import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { router, usePathname } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ADMIN_SESSION_HOURS, ADMIN_SIGN_IN_AGAIN, type AdminAccess } from '@sepia/contracts'
import NotFound from '../../app/+not-found'
import { ask } from '../api/http'
import { ApiError } from '../api/types'
import { AuthShell } from '../auth/AuthShell'
import { useSession } from '../auth/session'
import { Button, ErrorState, Loading } from '../components/ui'
import { config, needsSignIn } from '../lib/config'
import { DOOR } from './access'

/** The panel is a file of its own, asked for only after the server said yes: nobody else downloads it. */
const Panel = lazy(() => import('./Panel'))

/** Fixtures only: `?admin=no` and `?admin=again` show the two answers of somebody who may not come in. */
async function mockAccess(): Promise<AdminAccess> {
  const as = new URLSearchParams(globalThis.location.search).get('admin')
  if (as === 'no') throw new ApiError(404, '', 'not_found')
  if (as === 'again') throw new ApiError(401, '', ADMIN_SIGN_IN_AGAIN)
  return { ok: true, signInAgainAt: Date.now() + 9 * 3_600_000 }
}

/**
 * The door of the admin panel. The server decides (GET /api/admin/access), here and for every call of the panel. Whoever may
 * not come in sees the page of an address that does not exist.
 */
export default function Entry() {
  const session = useSession()
  if (!needsSignIn || session.status === 'signedOut') return <NotFound />
  if (session.status === 'loading') return <Wait />
  return <Door />
}

function Door() {
  const qc = useQueryClient()
  const access = useQuery({ queryKey: DOOR, queryFn: () => (config.mock ? mockAccess() : ask<AdminAccess>('GET', '/api/admin/access')), staleTime: 60_000, refetchInterval: 5 * 60_000 })
  const until = access.data?.signInAgainAt
  useEffect(() => {
    if (!until) return
    const t = setTimeout(() => void qc.invalidateQueries({ queryKey: DOOR }), Math.max(0, until - Date.now()) + 1_000)
    return () => clearTimeout(t)
  }, [until, qc])
  // An answer that says no counts at once, also when an earlier one said yes.
  const no = access.error instanceof ApiError ? access.error : null
  if (no?.code === ADMIN_SIGN_IN_AGAIN) return <SignInAgain />
  if (no?.status === 404 || no?.status === 401) return <NotFound />
  if (!access.data) return access.error ? <Page><ErrorState error={access.error} onRetry={() => void access.refetch()} /></Page> : <Wait />
  return (
    <NewVersion>
      <Suspense fallback={<Wait />}>
        <Panel signInAgainAt={access.data.signInAgainAt} />
      </Suspense>
    </NewVersion>
  )
}

function SignInAgain() {
  const session = useSession()
  const path = usePathname()
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try {
      await session.signOut()
    } finally {
      router.replace({ pathname: '/sign-in', params: { next: path } })
    }
  }
  return <AuthShell shape="ring" title="Sign in again" quiet="to go on." lead={`This page can be used for ${ADMIN_SESSION_HOURS} hours after signing in.`} footer={<Button label="Sign in again" size="lg" loading={busy} onPress={() => void go()} />} />
}

const Page = ({ children }: { children: ReactNode }) => <View style={{ flex: 1, justifyContent: 'center', padding: 24, maxWidth: 560, width: '100%', alignSelf: 'center' }}>{children}</View>
const Wait = () => (
  <View style={{ flex: 1 }}>
    <Loading />
  </View>
)

/** After a new release the file this tab asks for is gone. Loading the page again gets the new one. */
class NewVersion extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown }
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  render() {
    return this.state.error ? <Page><ErrorState error={new Error('Load the page again. If that does not help, the browser console says why.')} onRetry={() => globalThis.location.reload()} /></Page> : this.props.children
  }
}
