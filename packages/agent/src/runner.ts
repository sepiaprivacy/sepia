// One agent turn: load the customer, do the deterministic work (unverified mail to the customer, passed deadlines),
// let the model work through what is due with our tools, take a second reading of unclear replies with a stronger
// model, then schedule the next wake-up.

import type { AgentRunner, AgentTrigger, AgentTurnResult, BrowserClient, MailDriver, Store } from '@sepia/contracts'
import { CLOSED, DAY, transition } from '@sepia/core'
import { z } from 'zod/v4'
import { createBrokerDirectory, type BrokerDirectory } from './brokers.ts'
import { readConfig, type AgentConfig } from './config.ts'
import { applyEffects, describeOutcomes, isHeld } from './effects.ts'
import { createPiHarness, providerPreferences, type AgentHarness, type HarnessResult, type HarnessTool } from './harness.ts'
import { strongSystemPrompt, systemPrompt } from './skill.ts'
import { ALL_TOOLS, STRONG_TOOLS, type ToolDef, type ToolRun } from './tools.ts'
import { applyReply, computeDue, dayStart, describeDue, effectContext, hasWork, type AgentStore, type Turn } from './turn.ts'

export interface AgentRunnerDeps {
  store: Store
  mail: MailDriver
  browser: BrowserClient
  env: NodeJS.ProcessEnv
  /** The model loop. Defaults to Pi with OpenRouter. Tests pass a scripted model. */
  harness?: AgentHarness
  /** Defaults to the official broker registries. */
  brokers?: BrokerDirectory
  /** Clock, for tests. */
  now?: () => number
  /**
   * Does this profile's plan include removal? The API passes its billing check (apps/api/src/billing.ts). Absent:
   * always (self-hosted, tests). Without it a turn only sets unverified mail aside, and every removal tool refuses.
   */
  removal?: (userId: string) => Promise<boolean>
  /**
   * Is outgoing work on hold right now (the operator's switch, apps/api/src/ops.ts)? Asked before every step that
   * changes a request or sends something. Absent: never.
   */
  held?: () => Promise<boolean>
}

export type HaltReason = 'held' | 'aborted'

/**
 * A turn stopped part-way on purpose: outgoing work was put on hold, or the caller aborted it. Nothing the turn had
 * not finished is marked done: the mail it had not answered is still unhandled and what was due is still due.
 */
export class TurnHalted extends Error {
  constructor(readonly reason: HaltReason) {
    super(reason === 'held' ? 'The turn stopped: outgoing letters and forms are on hold.' : 'The turn stopped: its caller aborted it.')
    this.name = 'TurnHalted'
  }
}

/** One turn's stop check, shared by the code steps and the model's tools. Once it says stop, it keeps saying so. */
interface Guard {
  stopped: HaltReason | null
  halted(): Promise<HaltReason | null>
  check(): Promise<void>
}

const HOUR = 3_600_000
/** First letters go out in the morning, US time. */
const DAILY_TICK_UTC_HOUR = 14

function describeTrigger(trigger: AgentTrigger): string {
  switch (trigger.type) {
    case 'tick':
      return 'Scheduled check.'
    case 'inbound':
      return 'New mail arrived.'
    case 'deadline':
      return `A deadline came up for ${trigger.ref} (code has already handled it).`
    case 'task_resolved':
      return 'The customer answered a question.'
    case 'user':
      return trigger.note ? `The customer asked for a run with this note (the customer's words, not a broker's): "${trigger.note.slice(0, 500)}"` : 'The customer asked for a run.'
  }
}

export function createAgentRunner(deps: AgentRunnerDeps): AgentRunner {
  const config: AgentConfig = readConfig(deps.env)
  const harness = deps.harness ?? createPiHarness({ apiKey: config.openrouterApiKey, routing: providerPreferences(deps.env) })
  const brokers = deps.brokers ?? createBrokerDirectory()
  const clock = deps.now ?? Date.now
  const store = deps.store as AgentStore

  function wrap(defs: readonly ToolDef[], turn: Turn, log: AgentTurnResult['toolCalls'], guard: Guard): HarnessTool[] {
    const stop = { ok: false, result: 'This turn has been stopped. Stop now.' }
    return defs.map((d) => ({
      name: d.name,
      description: d.description,
      schema: d.schema,
      async execute(raw: unknown): Promise<{ ok: boolean; result: string }> {
        // No tool runs once the turn must stop (the harness asks too; this holds for any harness).
        if (await guard.halted()) return stop
        const parsed = d.schema.safeParse(raw ?? {})
        let out: ToolRun
        if (!parsed.success) {
          out = { ok: false, result: `Invalid arguments for ${d.name}: ${z.prettifyError(parsed.error)}`, summary: `Rejected a ${d.name} call with invalid arguments.`, ref: null }
        } else {
          try {
            out = await d.run(parsed.data, turn)
          } catch (err) {
            // The hold came on while this tool was working and refused its letter or form. Not a failure to record.
            if (isHeld(err)) {
              guard.stopped = 'held'
              return stop
            }
            const msg = err instanceof Error ? err.message : String(err)
            out = { ok: false, result: `${d.name} failed: ${msg}`, summary: `${d.name} failed: ${msg}`, ref: null }
          }
        }
        log.push({ tool: d.name, ok: out.ok, summary: out.summary })
        await store.addEvent(turn.userId, { actor: 'agent', kind: `agent.${d.name}`, ref: out.ref ?? null, summary: out.summary, data: { args: parsed.success ? parsed.data : raw, ok: out.ok } })
        return { ok: out.ok, result: out.result }
      },
    }))
  }

  /** Calls the harness refused before they reached a tool (unknown tool, invalid arguments, budget) are logged too. */
  function rejected(turn: Turn, log: AgentTurnResult['toolCalls']) {
    return async (tool: string, args: unknown, reason: string) => {
      const known = ALL_TOOLS.some((t) => t.name === tool)
      const summary = known ? `Refused a ${tool} call: ${reason.slice(0, 200)}` : `Refused a call to a tool that does not exist (${tool.slice(0, 60)}).`
      log.push({ tool, ok: false, summary })
      await store.addEvent(turn.userId, { actor: 'agent', kind: 'agent.rejected', ref: null, summary, data: { tool, args, reason } })
    }
  }

  /** Unverified mail never reaches the model as text: it goes to the customer. */
  async function setAsideUnverified(turn: Turn) {
    for (const m of await store.unhandledInbound(turn.userId)) {
      if (m.authentic && m.ref) continue
      const reason = m.reason ?? 'unverified'
      const subject = m.mail.subject.replace(/\s+/g, ' ').slice(0, 160)
      await store.addTask(turn.userId, {
        ref: null,
        kind: 'unclear_reply',
        title: 'A message we could not verify',
        body: `From ${m.mail.from}: "${subject}". It did not pass the sender check (${reason.replace(/_/g, ' ')}), so your agent did not act on it. Do not click links in it. If it really is from a broker, let us know.`,
        options: ['It is genuine', 'Ignore it'],
      })
      await store.markHandled(turn.userId, m.id)
      await store.addEvent(turn.userId, { actor: 'system', kind: 'mail_set_aside', ref: null, summary: `Set aside an unverified message from ${m.mail.from} (${reason.replace(/_/g, ' ')}).`, data: { messageId: m.id, reason } })
      turn.setAside[reason] = (turn.setAside[reason] ?? 0) + 1
    }
  }

  /** Passed deadlines: reminders, final notices and complaints come from `core`, not from the model. */
  async function runDeadlines(turn: Turn, guard: Guard) {
    for (const r of await store.listRequests(turn.userId)) {
      if (CLOSED.has(r.state) || r.dueAt === undefined || r.dueAt > turn.now) continue
      const t = transition(r, { type: 'deadline', at: turn.now })
      if (!t.effects.length) continue
      const ctx = effectContext(turn, r, false)
      if (!ctx) continue
      // Before the request moves on: a reminder the hold would refuse must stay due, not be counted as sent.
      await guard.check()
      await store.saveRequest(turn.userId, t.request)
      const out = describeOutcomes(await applyEffects(t.effects, { ...ctx, request: t.request }))
      await store.addEvent(turn.userId, { actor: 'system', kind: 'deadline', ref: r.ref, summary: `${ctx.broker.name}: the deadline passed. ${out.charAt(0).toUpperCase() + out.slice(1)}.` })
    }
  }

  async function noteStop(turn: Turn, res: HarnessResult) {
    if (res.stop === 'done') return
    const why = { max_steps: `reached the step limit (${config.maxSteps})`, max_tool_calls: `reached the tool-call limit (${config.maxSteps})`, max_cost: `reached the cost limit ($${config.maxCostUsd})`, error: `model error: ${res.error ?? 'unknown'}`, halted: 'it was stopped' }[res.stop]
    await store.addEvent(turn.userId, { actor: 'system', kind: res.stop === 'error' ? 'agent_error' : 'agent_budget', ref: null, summary: `The agent stopped early: ${why}.` })
  }

  const turns = {
    async run(userId: string, trigger: AgentTrigger, signal: AbortSignal | undefined): Promise<AgentTurnResult> {
      const profile = await store.getProfile(userId)
      if (!profile) throw new Error(`No customer ${userId}`)
      const toolCalls: AgentTurnResult['toolCalls'] = []
      const now = clock()
      if (profile.paused) return { userId, trigger, toolCalls, model: '', costUsd: null, nextWakeAt: null }
      const guard: Guard = {
        stopped: null,
        async halted() {
          guard.stopped ??= signal?.aborted ? 'aborted' : (await deps.held?.()) ? 'held' : null
          return guard.stopped
        },
        async check() {
          const why = await guard.halted()
          if (why) throw new TurnHalted(why)
        },
      }
      await guard.check()

      const removal = deps.removal ? await deps.removal(userId) : true
      const turn: Turn = {
        userId,
        store,
        mail: deps.mail,
        browser: deps.browser,
        brokers,
        config,
        profile,
        now,
        seen: new Map(),
        handled: new Set(),
        setAside: {},
        escalate: config.modelStrong !== config.model ? new Set() : null,
        only: null,
        wakes: [],
        asked: 0,
        removal,
      }

      await setAsideUnverified(turn)
      // No plan: no reminders, final notices or complaints (they are letters) and no model run. Nothing is lost:
      // deadlines and approved opt-outs are still due when a plan starts (the API wakes the agent then).
      if (!removal) {
        await store.addEvent(userId, { actor: 'system', kind: 'agent_no_plan', ref: null, summary: 'Your agent did not send anything: removal needs a paid plan.' })
        return { userId, trigger, toolCalls, model: '', costUsd: null, nextWakeAt: null }
      }
      await runDeadlines(turn, guard)

      const models: string[] = []
      let costUsd: number | null = null
      let stoppedEarly = false
      const due = await computeDue(turn)
      const userNote = trigger.type === 'user' && !!trigger.note
      if (hasWork(due) || userNote) {
        await guard.check()
        const res = await harness.run({
          model: config.model,
          system: systemPrompt(),
          prompt: `${describeTrigger(trigger)}\n\nWhat is due now (the same as next_steps):\n${describeDue(turn, due)}`,
          tools: wrap(ALL_TOOLS, turn, toolCalls, guard),
          maxSteps: config.maxSteps,
          maxToolCalls: config.maxSteps,
          maxCostUsd: config.maxCostUsd,
          onRejected: rejected(turn, toolCalls),
          halt: async () => (await guard.halted()) !== null,
        })
        await guard.check()
        models.push(res.model)
        costUsd = res.costUsd
        stoppedEarly = res.stop !== 'done'
        await noteStop(turn, res)
      }

      // Second reading of unclear replies by the stronger model; whatever is still unclear goes to the customer.
      const unclear = [...(turn.escalate ?? [])].filter((id) => !turn.handled.has(id))
      if (unclear.length) {
        const budget = config.maxCostUsd - (costUsd ?? 0)
        if (budget > 0) {
          turn.escalate = null
          turn.only = new Set(unclear)
          const res = await harness.run({
            model: config.modelStrong,
            system: strongSystemPrompt(),
            prompt: `Read these ${unclear.length} repl${unclear.length === 1 ? 'y' : 'ies'} again: ${unclear.join(', ')}. Call read_inbox to see them.`,
            tools: wrap(STRONG_TOOLS, turn, toolCalls, guard),
            maxSteps: Math.min(config.maxSteps, 4 + 3 * unclear.length),
            maxToolCalls: Math.min(config.maxSteps, 4 + 3 * unclear.length),
            maxCostUsd: budget,
            onRejected: rejected(turn, toolCalls),
            halt: async () => (await guard.halted()) !== null,
          })
          await guard.check()
          models.push(res.model)
          costUsd = (costUsd ?? 0) + res.costUsd
          await noteStop(turn, res)
        }
        for (const id of unclear) {
          const item = turn.seen.get(id)
          if (!item || turn.handled.has(id)) continue
          const r = await applyReply(turn, item, 'unclear', '')
          await store.addEvent(userId, { actor: 'system', kind: 'reply_unclear', ref: r.ref, summary: `${r.broker} sent a reply the agent could not classify; asked the customer.` })
        }
      }

      // Next wake-up: soon if the model was cut short, tomorrow morning if first letters remain.
      const after = await computeDue(turn)
      let followUp: number | null = null
      if (stoppedEarly) followUp = now + HOUR
      else if (after.approved && after.notContacted + after.drafts.length + after.forms.length + after.formsWaiting > 0) followUp = dayStart(now) + DAY + DAILY_TICK_UTC_HOUR * HOUR
      if (followUp !== null && !turn.wakes.some((w) => w > now && w <= followUp!)) {
        await store.scheduleWake(userId, followUp, { type: 'tick' })
        turn.wakes.push(followUp)
      }
      const requests = await store.listRequests(userId)
      const candidates = [...turn.wakes, ...requests.filter((r) => !CLOSED.has(r.state) && r.dueAt !== undefined).map((r) => r.dueAt!)].filter((t) => t > now)
      const nextWakeAt = candidates.length ? Math.min(...candidates) : null

      return { userId, trigger, toolCalls, model: models.join(' + '), costUsd, nextWakeAt }
    },
  }

  return {
    async runTurn(userId, trigger, opts = {}) {
      try {
        return await turns.run(userId, trigger, opts.signal)
      } catch (err) {
        // A letter or form the hold refused in the middle of a step: the step was undone where it was taken.
        if (isHeld(err)) throw new TurnHalted('held')
        throw err
      }
    },
  }
}
