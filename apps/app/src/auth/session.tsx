import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Platform } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { mockAuth } from '../api/mock'
import { setActiveProfile } from '../api/profile'
import { config, needsSignIn } from '../lib/config'
import { drafts } from '../lib/drafts'
import { clearExports } from '../lib/files'
import { unguessable } from '../lib/random'
import { forgetPush, registerPushIfGranted } from '../lib/push'
import { outbox } from '../lib/undo'
import { clearAllOnboarding } from '../onboarding/state'
import { openPurchase } from '../billing/openPurchase'
import { authCallbackURL, authClient, clearLocalAuth, dropStoredSession, signInWithKey } from './client'
import { memory } from './memory'

export interface SendLinkOptions {
  /** In-app path to continue to after the link is opened. */
  next?: string | null
}

export interface Session {
  /** none: this mode has no sign-in (self). */
  status: 'loading' | 'signedOut' | 'signedIn' | 'none'
  email: string | null
  /** Has this device ever been signed in? undefined while reading. */
  hasAccount: boolean | undefined
  /** `key`: no link was sent, because this is the store reviewers' demo address, which signs in with a key. */
  sendMagicLink(email: string, opts?: SendLinkOptions): Promise<'link' | 'key'>
  /** The demo account of the store reviewers (apps/api/src/review.ts). */
  signInWithKey?(email: string, key: string): Promise<void>
  /** Present when Google sign-in is configured. */
  signInWithGoogle?(opts?: SendLinkOptions): Promise<void>
  /** Mock mode only: stands in for clicking the link in the email. */
  completeMockSignIn?(email: string): Promise<void>
  signOut(): Promise<void>
  /**
   * After the account was deleted: forget the session, the active profile, cached data and that this device ever had
   * an account, without asking the server (it has already ended every session).
   */
  forgetLocally(): Promise<void>
}

const SessionContext = createContext<Session | null>(null)

export function useSession(): Session {
  const s = useContext(SessionContext)
  if (!s) throw new Error('useSession outside SessionProvider')
  return s
}

function useHasAccount(signedIn: boolean): [boolean | undefined, (v: boolean) => void] {
  const [hasAccount, setHasAccount] = useState<boolean | undefined>(undefined)
  useEffect(() => {
    void memory.hasAccount().then(setHasAccount)
  }, [])
  useEffect(() => {
    if (signedIn) {
      setHasAccount(true)
      void memory.markHasAccount()
    }
  }, [signedIn])
  return [hasAccount, setHasAccount]
}

function NoSignIn({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  useEffect(() => {
    void registerPushIfGranted()
  }, [])
  const value = useMemo<Session>(
    () => ({
      status: 'none',
      email: null,
      hasAccount: true,
      sendMagicLink: async () => 'link',
      signOut: async () => {},
      forgetLocally: async () => {
        await forgetUser()
        qc.clear()
      },
    }),
    [qc],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

/**
 * Everything that belongs to the signed-in person on this device goes on sign-out, their setup answers included
 * (a legal name and a city must not greet the next person who uses this browser).
 */
async function forgetUser() {
  drafts.clear()
  await setActiveProfile(null)
  await memory.setReturnTo(null)
  await memory.setCode(null)
  await clearAllOnboarding()
  clearExports()
}

/** The account is gone: this device should greet the next person as new (/register, not /sign-in). */
async function forgetAccount() {
  await forgetUser()
  await memory.forgetAccount()
  await openPurchase.set(null)
}

/** Before anything reads the keychain on a new install: what an earlier install left there goes (lib/secure.ts). */
export async function forgetEarlierInstall() {
  await dropStoredSession()
  await forgetAccount()
}

function MockSession({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [email, setEmail] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    void mockAuth.session().then(setEmail)
  }, [])
  const [hasAccount, setHasAccount] = useHasAccount(!!email)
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
      hasAccount,
      sendMagicLink: async (_address, opts) => {
        await memory.setReturnTo(opts?.next ?? null)
        await new Promise((r) => setTimeout(r, 600))
        return 'link'
      },
      signInWithGoogle: async (opts) => {
        await memory.setReturnTo(opts?.next ?? null)
        await completeMockSignIn('jordan.rivera@example.com')
      },
      completeMockSignIn,
      signOut: async () => {
        await outbox.flush()
        await mockAuth.signOut()
        await forgetUser()
        setEmail(null)
        qc.clear()
      },
      forgetLocally: async () => {
        await mockAuth.signOut()
        await forgetAccount()
        setHasAccount(false)
        setEmail(null)
        qc.clear()
      },
    }),
    [email, hasAccount, setHasAccount, completeMockSignIn, qc],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

function LiveSession({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const { data, isPending } = authClient.useSession()
  const email = data?.user?.email ?? null
  const [hasAccount, setHasAccount] = useHasAccount(!!email)
  useEffect(() => {
    // A new session (magic link return) changes what /api/me says.
    void qc.invalidateQueries()
    // On every launch with a session and after every sign-in: this device belongs to this sign-in now (lib/push.ts).
    if (email) void registerPushIfGranted()
  }, [email, qc])
  const value = useMemo<Session>(
    () => ({
      status: isPending ? 'loading' : email ? 'signedIn' : 'signedOut',
      email,
      hasAccount,
      sendMagicLink: async (address: string, opts) => {
        await memory.setReturnTo(opts?.next ?? null)
        // Written down before it is asked for: the email can be there before the answer is.
        const callbackURL = authCallbackURL(opts?.next, Platform.OS === 'web' ? undefined : await memory.askForLink(unguessable))
        const res = await authClient.signIn.magicLink({ email: address.trim(), callbackURL, newUserCallbackURL: callbackURL })
        if (res.error) throw new Error(res.error.message || 'Could not send the link. Try again.')
        if ((res.data as { key?: boolean } | null)?.key === true) return 'key'
        return 'link'
      },
      signInWithKey,
      signInWithGoogle: config.google
        ? async (opts) => {
            await memory.setReturnTo(opts?.next ?? null)
            const res = await authClient.signIn.social({ provider: 'google', callbackURL: authCallbackURL(opts?.next) })
            if (res.error) throw new Error(res.error.message || 'Could not start Google sign-in.')
          }
        : undefined,
      signOut: async () => {
        await outbox.flush()
        // While still signed in: this phone stops getting alerts for the account that is leaving it.
        await forgetPush()
        await authClient.signOut()
        await forgetUser()
        qc.clear()
      },
      forgetLocally: async () => {
        await clearLocalAuth()
        await forgetAccount()
        setHasAccount(false)
        qc.clear()
      },
    }),
    [email, isPending, hasAccount, setHasAccount, qc],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

/** Sign-in state for the current mode: none (self), mock, or Better Auth magic link / Google (cloud, dev). */
export const SessionProvider = !needsSignIn ? NoSignIn : config.mock ? MockSession : LiveSession
