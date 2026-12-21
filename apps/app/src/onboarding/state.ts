import { useCallback, useEffect, useRef, useState } from 'react'
import type { JurisdictionId } from '@brokerhub/core'
import type { OnboardingStep } from '@brokerhub/contracts'
import { needsAuthorization, needsSignIn } from '../lib/config'
import { kv } from '../lib/storage'

/** Every screen, in order. Phases group them for the progress bar's label. */
export const ALL_STEPS = [
  'welcome', // Hook
  'name',
  'quizEmailAge', // Confrontation
  'quizFootprint',
  'reveal',
  'agent', // The plan
  'jurisdiction',
  'account', // Set up (cloud only)
  'emails',
  'authorize', // cloud only
  'mailbox',
  'letter', // First letters
  'approve',
  'notifications', // Finish
  'plan',
  'launch',
] as const
export type StepId = (typeof ALL_STEPS)[number]

export const STEPS: StepId[] = ALL_STEPS.filter((s) => (s === 'account' ? needsSignIn : s === 'authorize' ? needsAuthorization : true))

export const PHASES: { label: string; steps: StepId[] }[] = [
  { label: 'Welcome', steps: ['welcome', 'name'] },
  { label: 'Your exposure', steps: ['quizEmailAge', 'quizFootprint', 'reveal'] },
  { label: 'Your plan', steps: ['agent', 'jurisdiction'] },
  { label: 'Set up', steps: ['account', 'emails', 'authorize', 'mailbox'] },
  { label: 'First letters', steps: ['letter', 'approve'] },
  { label: 'Finish', steps: ['notifications', 'plan', 'launch'] },
]
export const phaseOf = (s: StepId) => PHASES.find((p) => p.steps.includes(s))?.label ?? ''

/** Steps that would undo server work if you went back past them. */
export const NO_BACK: ReadonlySet<StepId> = new Set(['welcome', 'mailbox', 'notifications', 'plan', 'launch'])

/** Screens drawn on the dark "night" palette (the confrontation). */
export const NIGHT: ReadonlySet<StepId> = new Set(['reveal', 'agent'])

export interface OnboardingData {
  step: StepId
  legalName: string
  emailAge: EmailAge | null
  footprint: string[]
  jurisdiction: JurisdictionId | null
  city: string
  notifications: 'granted' | 'denied' | 'skipped' | null
  completed: boolean
}

export type EmailAge = 'lt2' | '2to5' | '5to10' | '10plus'

const EMPTY: OnboardingData = { step: 'welcome', legalName: '', emailAge: null, footprint: [], jurisdiction: null, city: '', notifications: null, completed: false }
const KEY = 'brokerhub.onboarding.v1'

export async function loadOnboarding(): Promise<OnboardingData | null> {
  const saved = await kv.get<OnboardingData>(KEY)
  if (!saved) return null
  return { ...EMPTY, ...saved, step: STEPS.includes(saved.step) ? saved.step : 'welcome' }
}

export async function clearOnboarding() {
  await kv.remove(KEY)
}

/** Where to resume when this device has no saved progress but the server does. */
export function stepForServer(step: OnboardingStep): StepId {
  const map: Record<OnboardingStep, StepId> = { profile: 'name', emails: 'emails', authorize: needsAuthorization ? 'authorize' : 'mailbox', mailbox: 'mailbox', approve: 'letter', done: 'notifications' }
  return map[step]
}

/** Onboarding answers, persisted on every change so the flow resumes after a magic-link round trip or a restart. */
export function useOnboardingState(initial: Partial<OnboardingData>) {
  const [data, setData] = useState<OnboardingData>({ ...EMPTY, ...initial })
  const [direction, setDirection] = useState<1 | -1>(1)
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    void kv.set(KEY, data)
  }, [data])
  const update = useCallback((patch: Partial<OnboardingData>) => setData((d) => ({ ...d, ...patch })), [])
  const go = useCallback((step: StepId, dir: 1 | -1 = 1) => {
    setDirection(dir)
    setData((d) => ({ ...d, step }))
  }, [])
  const next = useCallback(() => {
    setDirection(1)
    setData((d) => {
      const i = STEPS.indexOf(d.step)
      return { ...d, step: STEPS[Math.min(STEPS.length - 1, i + 1)]! }
    })
  }, [])
  const back = useCallback(() => {
    setDirection(-1)
    setData((d) => {
      const i = STEPS.indexOf(d.step)
      return { ...d, step: STEPS[Math.max(0, i - 1)]! }
    })
  }, [])
  return { data, update, go, next, back, direction }
}

export type OnboardingController = ReturnType<typeof useOnboardingState>

/** A rough, honest estimate of how many registered brokers hold a file on someone, from two quiz answers. */
export function exposureEstimate(emailAge: EmailAge | null, footprint: string[], registered: number): number {
  const base = { lt2: 70, '2to5': 120, '5to10': 170, '10plus': 220 }[emailAge ?? '2to5']
  const weights: Record<string, number> = { home: 60, voter: 40, shopping: 45, sweeps: 40, social: 30, moved: 30, car: 35, peopleSearch: 25 }
  const sum = footprint.reduce((n, f) => n + (weights[f] ?? 20), base)
  return Math.min(Math.round(registered * 0.72), Math.round(sum / 5) * 5)
}
