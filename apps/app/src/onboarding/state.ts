import { useCallback, useEffect, useRef, useState } from 'react'
import type { JurisdictionId } from '@sepia/core'
import type { OnboardingStep } from '@sepia/contracts'
import type { PlanId } from '@sepia/brand'
import { needsAuthorization } from '../lib/config'
import { kv } from '../lib/storage'

/**
 * Every screen, in order. Registration happens before onboarding (/register), so there is no account step: the flow
 * runs for an already signed-in person, on the active profile (theirs, or a dependent's).
 */
export const ALL_STEPS = [
  'welcome', // Hook
  'name',
  'quizEmailAge', // Confrontation
  'quizFootprint',
  'reveal',
  'agent', // The plan
  'jurisdiction', // saves the profile to the server
  'emails', // Set up
  'details', // all optional: what tells you apart from people with your name
  'authorize', // cloud only
  'mailbox',
  'letter', // First letters
  'approve',
  'notifications', // Finish (not for dependents: device and plan belong to the guardian)
  'plan',
  'launch',
] as const
export type StepId = (typeof ALL_STEPS)[number]

export type SubjectKind = 'self' | 'dependent'

export function stepsFor(kind: SubjectKind): StepId[] {
  return ALL_STEPS.filter((s) => {
    if (s === 'authorize') return needsAuthorization
    if (kind === 'dependent' && (s === 'notifications' || s === 'plan')) return false
    return true
  })
}

/** Your own flow (used by the gate). */
export const STEPS: StepId[] = stepsFor('self')

export const PHASES: { label: string; steps: StepId[] }[] = [
  { label: 'Welcome', steps: ['welcome', 'name'] },
  { label: 'Exposure', steps: ['quizEmailAge', 'quizFootprint', 'reveal'] },
  { label: 'The plan', steps: ['agent', 'jurisdiction'] },
  { label: 'Set up', steps: ['emails', 'details', 'authorize', 'mailbox'] },
  { label: 'First letters', steps: ['letter', 'approve'] },
  { label: 'Finish', steps: ['notifications', 'plan', 'launch'] },
]
export const phaseOf = (s: StepId) => PHASES.find((p) => p.steps.includes(s))?.label ?? ''

/** Steps that would undo server work if you went back past them. */
export const NO_BACK: ReadonlySet<StepId> = new Set(['welcome', 'mailbox', 'notifications', 'plan', 'launch'])

/** Screens drawn on the dark "deep water" palette (the confrontation). */
export const NIGHT: ReadonlySet<StepId> = new Set(['reveal', 'agent'])

export type EmailAge = 'none' | 'lt2' | '2to5' | '5to10' | '10plus'

export interface OnboardingData {
  step: StepId
  legalName: string
  emailAge: EmailAge | null
  footprint: string[]
  jurisdiction: JurisdictionId | null
  city: string
  notifications: 'granted' | 'denied' | 'skipped' | null
  /** The plan chosen on the plan step (free during beta, through the billing seam). */
  plan: Exclude<PlanId, 'self'> | null
  completed: boolean
}

export const EMPTY: OnboardingData = { step: 'welcome', legalName: '', emailAge: null, footprint: [], jurisdiction: null, city: '', notifications: null, plan: null, completed: false }

/** Progress is kept per profile, so a guardian can set up a child halfway and come back to their own. */
const keyFor = (profileId: string | null) => `sepia.onboarding.v2.${profileId ?? 'self'}`

export async function loadOnboarding(profileId: string | null): Promise<OnboardingData | null> {
  const saved = await kv.get<OnboardingData>(keyFor(profileId))
  if (!saved) return null
  return { ...EMPTY, ...saved, step: (ALL_STEPS as readonly string[]).includes(saved.step) ? saved.step : 'welcome' }
}

export async function clearOnboarding(profileId: string | null = null) {
  await kv.remove(keyFor(profileId))
}

/** True once the flow is past the server's last step (approve) but the person hasn't tapped through the finish. */
export function isFinishing(local: OnboardingData | null, kind: SubjectKind): boolean {
  if (!local || local.completed) return false
  const steps = stepsFor(kind)
  return steps.indexOf(local.step) > steps.indexOf('approve')
}

/** Where to resume when this device has no saved progress but the server does. */
export function stepForServer(step: OnboardingStep, kind: SubjectKind): StepId {
  const map: Record<OnboardingStep, StepId> = {
    profile: 'welcome',
    emails: 'emails',
    authorize: needsAuthorization ? 'authorize' : 'mailbox',
    mailbox: 'mailbox',
    approve: 'letter',
    done: kind === 'dependent' ? 'launch' : 'notifications',
  }
  return map[step]
}

/** Onboarding answers, persisted on every change so the flow resumes after a restart or a profile switch. */
export function useOnboardingState(initial: Partial<OnboardingData>, profileId: string | null, kind: SubjectKind) {
  const steps = stepsFor(kind)
  const [data, setData] = useState<OnboardingData>(() => {
    const d = { ...EMPTY, ...initial }
    return steps.includes(d.step) ? d : { ...d, step: 'welcome' }
  })
  const [direction, setDirection] = useState<1 | -1>(1)
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    void kv.set(keyFor(profileId), data)
  }, [data, profileId])
  const update = useCallback((patch: Partial<OnboardingData>) => setData((d) => ({ ...d, ...patch })), [])
  const go = useCallback((step: StepId, dir: 1 | -1 = 1) => {
    setDirection(dir)
    setData((d) => ({ ...d, step }))
  }, [])
  const next = useCallback(() => {
    setDirection(1)
    setData((d) => {
      const i = steps.indexOf(d.step)
      return { ...d, step: steps[Math.min(steps.length - 1, i + 1)]! }
    })
  }, [steps])
  const back = useCallback(() => {
    setDirection(-1)
    setData((d) => {
      const i = steps.indexOf(d.step)
      return { ...d, step: steps[Math.max(0, i - 1)]! }
    })
  }, [steps])
  return { data, update, go, next, back, direction, steps }
}

export type OnboardingController = ReturnType<typeof useOnboardingState>

/** A rough, honest estimate of how many registered brokers hold a file on someone, from two quiz answers. */
export function exposureEstimate(emailAge: EmailAge | null, footprint: string[], registered: number): number {
  const base = { none: 45, lt2: 70, '2to5': 120, '5to10': 170, '10plus': 220 }[emailAge ?? '2to5']
  const weights: Record<string, number> = { home: 60, voter: 40, shopping: 45, sweeps: 40, social: 30, moved: 30, car: 35, peopleSearch: 25, school: 30 }
  const sum = footprint.reduce((n, f) => n + (weights[f] ?? 20), base)
  return Math.min(Math.round(registered * 0.72), Math.round(sum / 5) * 5)
}
