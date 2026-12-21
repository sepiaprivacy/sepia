import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { mockAuth } from '../api/mock'
import { config, needsSignIn } from '../lib/config'
import { authClient, magicLinkCallbackURL } from './client'

export interface Session {
  /** none: this mode has no sign-in (self/dev). */
  status: 'loading' | 'signedOut' | 'signedIn' | 'none'
  email: string | null
  sendMagicLink(email: string): Promise<void>
  /** Mock mode only: stands in for clicking the link in the email. */
  completeMockSignIn?(email: string): Promise<void>
  signOut(): Promise<void>
}

const SessionContext = createContext<Session | null>(null)

export function useSession(): Session {
  const s = useContext(SessionContext)
  if (!s) throw new Error('useSession outside SessionProvider')
  return s
}

function NoSignIn({ children }: { children: ReactNode }) {
  const value = useMemo<Session>(() => ({ status: 'none', email: null, sendMagicLink: async () => {}, signOut: async () => {} }), [])
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

function MockSession({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [email, setEmail] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    void mockAuth.session().then(setEmail)
  }, [])
  const completeMockSignIn = useCallback(
    async (address: string) => {
      await mockAuth.signIn(address)
      setEmail(address.trim().toLowerCase())
      await qc.invalidateQueries()
    },
    [qc],
  )
  const value = useMemo<Session>(
    () => ({
      status: email === undefined ? 'loading' : email ? 'signedIn' : 'signedOut',
      email: email ?? null,
      sendMagicLink: async () => {
        await new Promise((r) => setTimeout(r, 600))
      },
      completeMockSignIn,
      signOut: async () => {
        await mockAuth.signOut()
        setEmail(null)
        qc.clear()
      },
    }),
    [email, completeMockSignIn, qc],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

function LiveSession({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const { data, isPending } = authClient.useSession()
  const email = data?.user?.email ?? null
  useEffect(() => {
    // A new session (magic link return) changes what /api/me says.
    void qc.invalidateQueries()
  }, [email, qc])
  const value = useMemo<Session>(
    () => ({
      status: isPending ? 'loading' : email ? 'signedIn' : 'signedOut',
      email,
      sendMagicLink: async (address: string) => {
        const res = await authClient.signIn.magicLink({ email: address.trim(), callbackURL: magicLinkCallbackURL() })
        if (res.error) throw new Error(res.error.message || 'Could not send the link. Try again.')
      },
      signOut: async () => {
        await authClient.signOut()
        qc.clear()
      },
    }),
    [email, isPending, qc],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

/** Sign-in state for the current mode: none (self/dev), mock, or Better Auth magic link (cloud). */
export const SessionProvider = !needsSignIn ? NoSignIn : config.mock ? MockSession : LiveSession
