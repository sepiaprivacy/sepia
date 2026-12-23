import type { Household } from '@sepia/contracts'

/**
 * May the profile stored on this device stay open? False: it is not yours to open (any more), go back to your own.
 * While the session or the household is still loading nothing is decided. A reload used to answer "no" right then, and
 * a parent working on a child's profile was put back on their own without a word.
 */
export function mayKeepProfile(p: { activeId: string; session: 'loading' | 'signedOut' | 'signedIn' | 'none'; families: boolean; household: Household | null | undefined }): boolean {
  if (!p.families || p.session === 'signedOut' || p.session === 'none') return false
  if (p.session === 'loading' || p.household === undefined) return true
  return !!p.household?.members.some((m) => m.profileId === p.activeId && m.canManage && !m.isMe)
}
