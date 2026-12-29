import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import type { JurisdictionId } from '@sepia/core'
import type { OnboardingStep } from '@sepia/contracts'
import type { PlanId } from '@sepia/brand'
import { config, needsAuthorization } from '../lib/config'
import { kv } from '../lib/storage'

/**
 * Every screen, in order. Registration happens before onboarding (/register), so there is no account step: the flow
 * runs for an already signed-in person, on the active profile (theirs, or a dependent's).
 *
 * Two questions (name, place) lead straight to the free audit with real results. Everything after it sets up removal
 * and is only walked by someone who wants removal: plan, emails, details, authorization, first letters.
 */
export const ALL_STEPS = [
  'welcome', // Hook
  'name',
  'jurisdiction', // saves the profile to the server and starts the audit
  'audit', // real results as they arrive; "keep the audit only" leaves the flow here
  'agent', // The plan
  'plan', // hosted only, your own profile only
  'emails', // Set up
  'details', // all optional: what tells you apart from people with your name
  'authorize', // cloud only
  'letter', // the first letter as it goes out, and the yes to all of them
  'notifications', // how often we write; not for dependents, whose guardian has the device. Then Home, with the work under way
] as const
export type StepId = (typeof ALL_STEPS)[number]

export type SubjectKind = 'self' | 'dependent'

/** The whole flow of an audit-only install: what the search needs, what tells namesakes apart, the results. */
export const AUDIT_STEPS: StepId[] = ['welcome', 'name', 'jurisdiction', 'details', 'audit']

export function stepsFor(kind: SubjectKind, auditOnly = false): StepId[] {
  if (auditOnly) return AUDIT_STEPS
  return ALL_STEPS.filter((s) => {
    if (s === 'authorize') return needsAuthorization
    // Plans are the hosted service's. Running Sepia yourself has none, and a dependent is covered by the guardian's.
    if (s === 'plan') return kind === 'self' && config.mode !== 'self'
    if (s === 'notifications') return kind === 'self'
    return true
  })
}

/** Your own flow (used by the gate). */
export const STEPS: StepId[] = stepsFor('self')

export const PHASES: { label: string; steps: StepId[] }[] = [
  { label: 'Welcome', steps: ['welcome', 'name', 'jurisdiction'] },
  { label: 'Your audit', steps: ['audit'] },
  { label: 'Removal', steps: ['agent', 'plan'] },
  { label: 'Set up', steps: ['emails', 'details', 'authorize'] },
  { label: 'First letters', steps: ['letter'] },
  { label: 'Finish', steps: ['notifications'] },
]
export const phaseOf = (s: StepId) => PHASES.find((p) => p.steps.includes(s))?.label ?? ''
/** The phases somebody goes through, in their order, for the bar. */
export const phasesOf = (steps: readonly StepId[]) => [...new Set(steps.map(phaseOf))]

/** Steps that would undo server work if you went back past them. */
export const NO_BACK: ReadonlySet<StepId> = new Set(['welcome', 'letter', 'notifications'])

export interface OnboardingData {
  step: StepId
  legalName: string
  jurisdiction: JurisdictionId | null
  /** Two-letter US state, also where no state law is on file (jurisdiction 'us-other'). */
  region: string | null
  city: string
  notifications: 'granted' | 'denied' | 'skipped' | null
  /** The plan chosen on the plan step (free during beta, through the billing seam). */
  plan: Exclude<PlanId, 'self'> | null
  /** For how many people. null: not chosen yet, which is one. */
  people: number | null
  /** Chose to keep the free audit and not set up removal (for now). The dashboard offers to carry on. */
  auditOnly: boolean
  completed: boolean
}

export const EMPTY: OnboardingData = { step: 'welcome', legalName: '', jurisdiction: null, region: null, city: '', notifications: null, plan: null, people: null, auditOnly: false, completed: false }

/**
 * Progress is kept per account and per profile: a guardian can set up a child halfway and come back to their own,
 * and a second person signing in on the same browser never sees the first person's answers.
 */
const PREFIX = 'sepia.onboarding.v3.'
const INDEX = `${PREFIX}index`
const keyFor = (userId: string, profileId: string | null) => `${PREFIX}${userId}.${profileId ?? 'self'}`

async function remember(key: string) {
  // The keychain cannot be listed, so the keys in use are kept in one small index.
  const index = (await kv.get<string[]>(INDEX)) ?? []
  if (!index.includes(key)) await kv.set(INDEX, [...index, key])
}

export async function loadOnboarding(userId: string, profileId: string | null): Promise<OnboardingData | null> {
  const saved = await kv.get<OnboardingData>(keyFor(userId, profileId))
  if (!saved) return null
  // Saved when there was a Family plan: the same wish now is one plan and somebody added to it.
  const old = (saved.plan as string) === 'family' ? { plan: 'sepia' as const, people: 2 } : null
  // Steps that were pages of their own.
  const now = ({ mailbox: 'letter', approve: 'letter', launch: 'notifications' } as Record<string, StepId>)[saved.step] ?? saved.step
  return { ...EMPTY, ...saved, ...old, step: (ALL_STEPS as readonly string[]).includes(now) ? now : 'welcome' }
}

export async function clearOnboarding(userId: string, profileId: string | null = null) {
  await kv.remove(keyFor(userId, profileId))
}

/** Sign-out and account deletion: nobody's setup answers (a legal name, a city) stay on the device. */
export async function clearAllOnboarding() {
  for (const key of (await kv.get<string[]>(INDEX)) ?? []) await kv.remove(key)
  await kv.remove(INDEX)
  // Answers saved by earlier versions under keys that were not tied to an account.
  if (Platform.OS === 'web') {
    try {
      const ls = globalThis.localStorage
      for (let i = (ls?.length ?? 0) - 1; i >= 0; i--) {
        const k = ls!.key(i)
        if (k && k.startsWith('sepia.onboarding.')) ls!.removeItem(k)
      }
    } catch {
      // storage unavailable: nothing to clear
    }
  } else {
    await kv.remove('sepia.onboarding.v2.self')
  }
}

/** True once the letters are approved, which is the server's last step, and the question after it is still open here. */
export function isFinishing(local: OnboardingData | null, kind: SubjectKind, auditOnly = false): boolean {
  if (!local || local.completed || auditOnly) return false
  const steps = stepsFor(kind)
  return steps.indexOf(local.step) > steps.indexOf('letter')
}

/** Where to resume when this device has no saved progress but the server does. */
export function stepForServer(step: OnboardingStep, kind: SubjectKind): StepId {
  const map: Record<OnboardingStep, StepId> = {
    profile: 'welcome',
    // Name and place are saved: the audit and the choice to set up removal come next.
    emails: 'audit',
    authorize: 'audit',
    mailbox: 'letter',
    approve: 'letter',
    done: kind === 'dependent' ? 'letter' : 'notifications',
  }
  return map[step]
}

/** The furthest screen the server's state allows. Saved progress beyond it belongs to another state of the account. */
const FURTHEST: Record<OnboardingStep, StepId> = { profile: 'jurisdiction', emails: 'authorize', authorize: 'authorize', mailbox: 'letter', approve: 'letter', done: 'notifications' }

/**
 * Saved progress is trusted only as far as the server agrees. A saved step beyond what the server has (a profile that
 * was never saved, an authorization that is not signed) is dropped for the server's own resume point.
 */
export function reconcile(local: OnboardingData | null, server: OnboardingStep | null | undefined, kind: SubjectKind, auditOnly = false): OnboardingData | null {
  if (!local || !server) return local
  if (auditOnly) {
    // The only thing the server has to agree with is that a name and a place are saved.
    if (server === 'profile') return AUDIT_STEPS.indexOf(local.step) <= AUDIT_STEPS.indexOf('jurisdiction') ? local : null
    return AUDIT_STEPS.includes(local.step) ? local : { ...local, step: 'audit' }
  }
  const steps = stepsFor(kind)
  const limit = FURTHEST[server] === 'authorize' && !needsAuthorization ? 'letter' : FURTHEST[server]
  if (steps.indexOf(local.step) <= steps.indexOf(limit)) return local
  // Nothing was saved under this account yet: the answers on the device are not its answers.
  if (server === 'profile') return null
  return { ...local, step: stepForServer(server, kind) }
}

/** Onboarding answers, persisted on every change so the flow resumes after a restart or a profile switch. */
export function useOnboardingState(initial: Partial<OnboardingData>, userId: string, profileId: string | null, kind: SubjectKind, auditOnly = false) {
  const steps = stepsFor(kind, auditOnly)
  const [data, setData] = useState<OnboardingData>(() => {
    const d = { ...EMPTY, ...initial }
    return steps.includes(d.step) ? d : { ...d, step: 'welcome' }
  })
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const key = keyFor(userId, profileId)
    void kv.set(key, data)
    void remember(key)
  }, [data, userId, profileId])
  const update = useCallback((patch: Partial<OnboardingData>) => setData((d) => ({ ...d, ...patch })), [])
  const go = useCallback((step: StepId) => setData((d) => ({ ...d, step })), [])
  const next = useCallback(() => {
    setData((d) => {
      const i = steps.indexOf(d.step)
      return { ...d, step: steps[Math.min(steps.length - 1, i + 1)]! }
    })
  }, [steps])
  const back = useCallback(() => {
    setData((d) => {
      const i = steps.indexOf(d.step)
      return { ...d, step: steps[Math.max(0, i - 1)]! }
    })
  }, [steps])
  return { data, update, go, next, back, steps, auditOnly }
}

export type OnboardingController = ReturnType<typeof useOnboardingState>
