import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Household, HouseholdMember } from '@sepia/contracts'
import { PROFILE_SCOPED, useHousehold } from '../api'
import { getActiveProfile, loadActiveProfile, onActiveProfileChange, setActiveProfile } from '../api/profile'
import { mayKeepProfile } from './keep'
import { useSession } from '../auth/session'
import { familiesEnabled } from '../lib/config'
import { drafts } from '../lib/drafts'
import { outbox } from '../lib/undo'

export interface ProfileContextValue {
  /** The profile being viewed (X-Sepia-Profile), or null for your own. */
  activeId: string | null
  /** undefined while loading; null when not in a household (or in self mode). */
  household: Household | null | undefined
  /** You, as a household member (null outside a household). */
  meMember: HouseholdMember | null
  /** The dependent being viewed, or null when viewing yourself. */
  viewing: HouseholdMember | null
  /** Profiles you can open: yourself and dependents you manage. */
  manageable: HouseholdMember[]
  /** Owner or admin: may invite, add dependents and remove people. */
  canAdminister: boolean
  switchTo(profileId: string | null): Promise<void>
}

const ProfileContext = createContext<ProfileContextValue>({
  activeId: null,
  household: null,
  meMember: null,
  viewing: null,
  manageable: [],
  canAdminister: false,
  switchTo: async () => {},
})

export const useProfile = () => useContext(ProfileContext)

/**
 * Owns the active profile. Switching cancels in-flight profile requests, stores the choice (per device), and resets
 * every profile-scoped query so nothing from the previous person is ever shown under the new one.
 */
export function ProfileProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const session = useSession()
  const [ready, setReady] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(getActiveProfile())
  const signedIn = session.status === 'signedIn'
  const householdQ = useHousehold(signedIn)
  const household = familiesEnabled ? (signedIn ? householdQ.data : null) : null

  useEffect(() => {
    void loadActiveProfile().then((id) => {
      setActiveId(id)
      setReady(true)
    })
    return onActiveProfileChange(setActiveId)
  }, [])

  const switchTo = useCallback(
    async (profileId: string | null) => {
      const own = household?.members.find((m) => m.isMe)?.profileId
      const next = profileId && profileId !== own ? profileId : null
      if (next === getActiveProfile()) return
      // An answer still waiting on this phone belongs to the profile it was given for: it goes out first.
      await outbox.flush()
      drafts.clear()
      await qc.cancelQueries({ predicate: (q) => PROFILE_SCOPED.has(String(q.queryKey[0])) })
      await setActiveProfile(next)
      await qc.resetQueries({ predicate: (q) => PROFILE_SCOPED.has(String(q.queryKey[0])) })
    },
    [household, qc],
  )

  // A stored profile you can no longer open (removed, left the household, signed in as someone else): go home.
  useEffect(() => {
    if (!ready || !activeId) return
    if (!mayKeepProfile({ activeId, session: session.status, families: familiesEnabled, household })) void switchTo(null)
  }, [ready, activeId, household, session.status, switchTo])

  const value = useMemo<ProfileContextValue>(() => {
    const members = household?.members ?? []
    const meMember = members.find((m) => m.isMe) ?? null
    const manageable = members.filter((m) => m.canManage && m.status === 'active')
    return {
      activeId,
      household: familiesEnabled ? (signedIn ? household : null) : null,
      meMember,
      viewing: activeId ? (members.find((m) => m.profileId === activeId) ?? null) : null,
      manageable,
      canAdminister: meMember?.role === 'owner' || meMember?.role === 'admin',
      switchTo,
    }
  }, [activeId, household, signedIn, switchTo])

  if (!ready) return null
  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>
}

/** "Maya" for a member, or a fallback. */
export function memberFirstName(m: HouseholdMember | null | undefined, fallback = 'them'): string {
  const n = m?.name?.trim()
  return n ? n.split(/\s+/)[0]! : fallback
}

/** The first name of the dependent on screen, or null on your own profile: for words that must say whose it is. */
export function useDependentName(): string | null {
  const { activeId, viewing } = useProfile()
  return activeId && viewing?.kind === 'dependent' ? memberFirstName(viewing) : null
}
