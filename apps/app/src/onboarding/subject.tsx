import { createContext, useContext } from 'react'
import { firstName } from '../lib/format'

/**
 * Whose onboarding this is. The flow is the same for a dependent (a child, or an adult you manage), with copy that
 * talks about them, and the authorization signed by the guardian on their behalf.
 */
export interface Subject {
  kind: 'self' | 'dependent'
  /** The dependent's name as the household knows it (dependent only). */
  name: string | null
  relationship: 'child' | 'managed_adult' | null
  /** The signed-in guardian's saved legal name (dependent only; it is what they sign with). */
  guardianName: string | null
}

export const SubjectContext = createContext<Subject>({ kind: 'self', name: null, relationship: null, guardianName: null })
export const useSubject = () => useContext(SubjectContext)

/** Copy helpers: "you"/"your" for yourself, "Maya"/"Maya's" for a dependent. */
export function useWho(legalName?: string) {
  const s = useSubject()
  const dep = s.kind === 'dependent'
  const first = firstName(legalName || s.name || '') || (dep ? 'them' : '')
  return {
    dep,
    first,
    /** "you" | "Maya" */
    you: dep ? first : 'you',
    /** "You" | "Maya" */
    You: dep ? first : 'You',
    /** "your" | "Maya's" */
    your: dep ? `${first}'s` : 'your',
    /** "Your" | "Maya's" */
    Your: dep ? `${first}'s` : 'Your',
    /** "you have" | "Maya has" */
    youHave: dep ? `${first} has` : 'you have',
    guardianName: s.guardianName,
  }
}
