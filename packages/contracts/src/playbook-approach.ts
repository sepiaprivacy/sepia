// The shapes of an approach to one company (docs/playbook.md "The strategist"). The rules are in core/approach.ts.

import { z } from 'zod'
import { MAX_WAIT_DAYS, SAY_LINES, type ActiveApproach, type ApproachEnd, type ApproachPlan, type ApproachStatus, type Arm, type PlanProblem, type PlaybookResult, type PlaybookSubject, type Route } from '@sepia/core'
import type { PlaybookEntry } from './playbook.ts'

export const ApproachPlanInput = z.strictObject({
  first: z.enum(['email', 'form']).nullable(),
  sayWhenStalled: z.enum(SAY_LINES).nullable(),
  waitDays: z.number().int().min(0).max(MAX_WAIT_DAYS),
}) satisfies z.ZodType<ApproachPlan>

/** What the strategist hands in. `evidence`: ids of facts and of ended requests it was shown. */
export const ApproachProposal = z.strictObject({ plan: ApproachPlanInput, reason: z.string().trim().min(20).max(400), evidence: z.array(z.string().max(60)).min(1).max(20) })
export type ApproachProposal = z.infer<typeof ApproachProposal>

/** An approach as staff see it, with how it did. */
export interface PlaybookApproach {
  id: string
  subject: PlaybookSubject
  plan: ApproachPlan
  /** The plan in one plain sentence, written by code. */
  says: string
  status: ApproachStatus
  /** The strategist's reason. */
  reason: string
  evidence: string[]
  createdAt: number
  usedAt: number | null
  endedAt: number | null
  ended: ApproachEnd | null
  /** Taken into use by the owner. */
  approved: boolean
  /** Requests that ended with it, and those of the same time that went the old way. */
  tried: Arm
  before: Arm
}

export type ApproachWhy = PlanProblem | 'learning_off' | 'unknown_company' | 'not_brokers' | 'on_trial' | 'tried_before' | 'no_evidence' | 'bad_reason'
export type ApproachProposed = { ok: true; id: string } | { ok: false; why: ApproachWhy; say: string }

/** What is known about the way to one broker, for the code that chooses it. */
export interface PlaybookRoute extends Route {
  active: ActiveApproach[]
}

/** One ended request as the strategist sees it. No day, no law, nothing that leads to anybody. */
export interface EndedRequest {
  id: string
  channel: 'email' | 'form'
  letter: string
  result: PlaybookResult
  daysToAnswer: number | null
  daysToEnd: number | null
  approach: string | null
}

export interface PlaybookStudy {
  entry: PlaybookEntry
  route: PlaybookRoute
  ended: EndedRequest[]
  /** Every approach so far, newest first. */
  approaches: PlaybookApproach[]
}

const SAY = {
  name_what_is_missing: 'asks them to say exactly what is missing',
  opt_out_now: 'asks them to stop the sale at once if the deletion takes longer',
  all_brands: 'asks them to apply it to all their brands',
} as const

/** The plan in one plain sentence. */
export function planText(p: ApproachPlan): string {
  const parts = [
    p.first === 'email' ? 'the first request goes by letter' : p.first === 'form' ? 'the first request goes through the web form' : '',
    p.sayWhenStalled ? `a reminder also ${SAY[p.sayWhenStalled]}` : '',
    p.waitDays ? `the first reminder waits ${p.waitDays} more ${p.waitDays === 1 ? 'day' : 'days'}` : '',
  ].filter(Boolean)
  const text = parts.join(', and ') || 'everything goes as usual'
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`
}
