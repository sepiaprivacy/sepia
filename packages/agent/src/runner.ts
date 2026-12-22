// One agent turn: load the customer, do the deterministic work (unverified mail to the customer, replies filed while
// on hold, passed deadlines), let the model work through what is due with our tools, take a second reading of unclear
// replies with a stronger model, then schedule the next wake-up.
//
// Four things can narrow a turn:
// - Paused by the person: a full stop. Nothing runs, no model reads their mail; it waits unread until they resume.
// - On hold (no plan covers removal): requests keep their state, replies are still filed by the cheap model, nothing
//   is sent. See `fileReply` in turn.ts.
// - Over a spend cap (budget.ts): no model and no browser; letters from templates and deadlines still go out.
// - The profile was deleted while the turn ran: every further tool call stops.

import type { AgentRunner, AgentTrigger, AgentTurnResult, BrowserClient, MailDriver, Store } from '@sepia/contracts'
import { CLOSED, DAY, transition } from '@sepia/core'
import { z } from 'zod/v4'
import { createBrokerDirectory, type BrokerDirectory } from './brokers.ts'
import { checkBudget, noteBudgetStop } from './budget.ts'
import { readConfig, type AgentConfig } from './config.ts'
import { applyEffects, describeOutcomes } from './effects.ts'
import { createPiHarness, type AgentHarness, type HarnessResult, type HarnessRun, type HarnessTool } from './harness.ts'
import { isPeopleSearchRef } from './people-search.ts'
import { strongSystemPrompt, systemPrompt } from './skill.ts'
import { ALL_TOOLS, HOLD_TOOLS, STRONG_TOOLS, type ToolDef, type ToolRun } from './tools.ts'
import { applyReply, brokerText, computeDue, dayStart, describeDue, effectContext, filedOnHold, fileReply, hasWork, ledger, type AgentStore, type Turn } from './turn.ts'

/** What the customer's plan allows right now, as the API's billing check sees it. */
export interface PlanStanding {
  /** The plan includes removal: letters, web forms, opt-outs. */
  removal: boolean
  /** How the plan is paid. A monthly plan works at the monthly pace (config.ts); null (no bought plan) is the yearly pace. */
  period: 'monthly' | 'yearly' | null
}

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
   * always (self-hosted, tests). Without it a turn only files what brokers answer, and every tool that sends refuses.
   */
  removal?: (userId: string) => Promise<boolean>
  /** The same check with how the plan is paid, which sets the pace. Wins over `removal` when both are given. */
  plan?: (userId: string) => Promise<PlanStanding>
  /** Where errors that must not stop a turn are reported (a ledger write that failed). Defaults to stderr. */
  log?: { error(msg: string, fields?: Record<string, unknown>): void }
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
  const harness = deps.harness ?? createPiHarness({ apiKey: config.openrouterApiKey })
  const brokers = deps.brokers ?? createBrokerDirectory()
  const clock = deps.now ?? Date.now
  const store = deps.store as AgentStore

  function wrap(defs: readonly ToolDef[], turn: Turn, log: AgentTurnResult['toolCalls']): HarnessTool[] {
    return defs.map((d) => ({
      name: d.name,
      description: d.description,
      schema: d.schema,
      async execute(raw: unknown): Promise<{ ok: boolean; result: string }> {
        // The person deleted their account while this turn ran: stop here, start nothing, record nothing.
        if (turn.gone || !(await store.getProfile(turn.userId))) {
          turn.gone = true
          return { ok: false, result: 'This customer no longer exists. Stop now.' }
        }
        const parsed = d.schema.safeParse(raw ?? {})
        let out: ToolRun
        if (!parsed.success) {
          out = { ok: false, result: `Invalid arguments for ${d.name}: ${z.prettifyError(parsed.error)}`, summary: `Rejected a ${d.name} call with invalid arguments.`, ref: null }
        } else {
          try {
            out = await d.run(parsed.data, turn)
          } catch (err) {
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

  /**
   * Replies filed while the agent was on hold are acted on first, by code and before any deadline: the letter or form
   * the answer calls for. Two kinds are left for the model to read again instead: `unclear`, which gets the stronger
   * model's second reading now, and `verify_link`, whose link can only be opened from a message read in this turn.
   */
  async function applyFiled(turn: Turn) {
    for (const m of await store.unhandledInbound(turn.userId)) {
      if (!m.authentic || !m.ref || isPeopleSearchRef(m.ref) || !m.classifiedAs || m.classifiedAs === 'unclear' || m.classifiedAs === 'verify_link') continue
      try {
        const r = await applyReply(turn, { id: m.id, ref: m.ref, mail: m.mail }, m.classifiedAs, m.quote ?? '')
        await store.addEvent(turn.userId, { actor: 'system', kind: 'reply_applied', ref: r.ref, summary: `${r.broker} had replied (${m.classifiedAs.replace(/_/g, ' ')}) while your agent was on hold. Request is now ${r.to.replace(/_/g, ' ')}.${r.outcome ? ' ' + r.outcome.charAt(0).toUpperCase() + r.outcome.slice(1) + '.' : ''}` })
      } catch (err) {
        // Its request or broker is gone (the list was refreshed): nothing to act on, and nothing to read again.
        await store.markHandled(turn.userId, m.id)
        await store.addEvent(turn.userId, { actor: 'system', kind: 'reply_dropped', ref: m.ref, summary: 'A reply filed earlier could not be matched to a request any more.', data: { error: err instanceof Error ? err.message : String(err) } })
      }
    }
  }

  /** One model run, and its cost into the spend ledger. */
  async function modelRun(turn: Turn, run: HarnessRun): Promise<HarnessResult> {
    const res = await harness.run(run)
    if (res.steps > 0 || res.costUsd > 0) await ledger(turn, () => store.addSpend?.(turn.userId, { kind: 'turn', model: res.model, usd: res.costUsd, outcome: res.stop, steps: res.steps }))
    return res
  }

  /**
   * When to try again after a turn was cut short (model error, step or cost limit): 1, 2, 4 hours and so on, and after
   * `earlyStopsPerDay` in 24 hours not at all. The daily check is then the next try, so a stuck customer costs a few
   * turns a day, not twenty-four.
   */
  async function retryAfterEarlyStop(turn: Turn): Promise<number | null> {
    if (!store.countEvents) return turn.now + HOUR
    const since = turn.now - DAY
    const stops = (await store.countEvents(turn.userId, 'agent_error', since)) + (await store.countEvents(turn.userId, 'agent_budget', since))
    if (stops >= config.earlyStopsPerDay) return null
    return turn.now + HOUR * 2 ** Math.max(0, stops - 1)
  }

  /**
   * A verified reply with no text of its own (an empty body, an attachment only, nothing but our letter quoted back)
   * gives a model nothing to quote, so it could never be filed: it would be read again on every wake for ever, at a
   * cost each time, while its request stood still. Code hands it to the customer now (on hold: files it as unclear).
   */
  async function setAsideUnreadable(turn: Turn) {
    for (const m of await store.unhandledInbound(turn.userId)) {
      if (!m.authentic || !m.ref || isPeopleSearchRef(m.ref) || filedOnHold(turn, m) || brokerText(m.mail.text).length >= 3) continue
      const item = { id: m.id, ref: m.ref, mail: m.mail }
      try {
        if (!turn.removal) await fileReply(turn, item, 'unclear', '')
        else {
          const r = await applyReply(turn, item, 'unclear', '')
          await store.addEvent(turn.userId, { actor: 'system', kind: 'reply_unclear', ref: r.ref, summary: `${r.broker} sent a reply with no text to read (it may be an attachment); asked the customer.` })
        }
      } catch {
        await store.markHandled(turn.userId, m.id) // its request is gone: nothing to act on
      }
    }
  }

  /** Passed deadlines: reminders, final notices and complaints come from `core`, not from the model. */
  async function runDeadlines(turn: Turn) {
    // A broker whose reply is waiting to be read has answered: no reminder tells it that it did not.
    const answered = new Set((await store.unhandledInbound(turn.userId)).filter((m) => m.authentic && m.ref).map((m) => m.ref))
    for (const r of await store.listRequests(turn.userId)) {
      if (CLOSED.has(r.state) || r.dueAt === undefined || r.dueAt > turn.now || answered.has(r.ref)) continue
      const t = transition(r, { type: 'deadline', at: turn.now })
      if (!t.effects.length) continue
      const ctx = effectContext(turn, r, false)
      if (!ctx) continue
      await store.saveRequest(turn.userId, t.request)
      const out = describeOutcomes(await applyEffects(t.effects, { ...ctx, request: t.request }))
      await store.addEvent(turn.userId, { actor: 'system', kind: 'deadline', ref: r.ref, summary: `${ctx.broker.name}: the deadline passed. ${out.charAt(0).toUpperCase() + out.slice(1)}.` })
    }
  }

  async function noteStop(turn: Turn, res: HarnessResult) {
    if (res.stop === 'done') return
    const why = { max_steps: `reached the step limit (${config.maxSteps})`, max_tool_calls: `reached the tool-call limit (${config.maxSteps})`, max_cost: `reached the cost limit ($${config.maxCostUsd})`, error: `model error: ${res.error ?? 'unknown'}` }[res.stop]
    await store.addEvent(turn.userId, { actor: 'system', kind: res.stop === 'error' ? 'agent_error' : 'agent_budget', ref: null, summary: `The agent stopped early: ${why}.` })
  }

  return {
    async runTurn(userId: string, trigger: AgentTrigger): Promise<AgentTurnResult> {
      const profile = await store.getProfile(userId)
      if (!profile) throw new Error(`No customer ${userId}`)
      const toolCalls: AgentTurnResult['toolCalls'] = []
      // Paused by the person: a full stop. No model reads their mail and nothing is filed, asked or sent. New mail
      // stays unread; the first turn after they resume reads it before any reminder goes out (`runDeadlines`).
      if (profile.paused) return { userId, trigger, toolCalls, model: '', costUsd: null, nextWakeAt: null }
      const now = clock()

      const plan: PlanStanding = deps.plan ? await deps.plan(userId) : { removal: deps.removal ? await deps.removal(userId) : true, period: null }
      // On hold: no plan covers removal (the free audit, or a plan that ended).
      const removal = plan.removal
      const budget = () => checkBudget(store, config.caps, userId, clock())
      const turn: Turn = {
        userId,
        store,
        mail: deps.mail,
        browser: deps.browser,
        brokers,
        // A plan paid by the month works at the monthly pace (docs/billing.md, "Pacing").
        config: plan.period === 'monthly' ? { ...config, lettersPerDay: config.lettersPerDayMonthly, formsPerDay: config.formsPerDayMonthly } : config,
        profile,
        now,
        seen: new Map(),
        handled: new Set(),
        setAside: {},
        // The second reading by the stronger model is for a working agent; on hold the cheap model files and that is all.
        escalate: removal && config.modelStrong !== config.model ? new Set() : null,
        only: null,
        wakes: [],
        asked: 0,
        removal,
        logError: (msg, err) => (deps.log ?? { error: (m: string, f?: Record<string, unknown>) => console.error(m, f) }).error(msg, { err }),
        overBudget: async () => (await budget()).stop !== null,
      }

      await setAsideUnverified(turn)
      await setAsideUnreadable(turn)
      const spent = await budget()
      const ai = spent.stop === null
      if (!ai) await noteBudgetStop(store, userId, spent, now, { sending: removal })

      // On hold: requests keep their state and nothing is sent. No reminders, final notices or complaints (they are
      // letters), no forms, no opt-outs. What brokers answer is still filed, by the cheap model only, so the person
      // sees the outcome of what was already sent; deadlines and approved opt-outs are due again when work resumes.
      if (!removal) {
        const waiting = (await computeDue(turn)).inbox
        if (!waiting || !ai) return { userId, trigger, toolCalls, model: '', costUsd: null, nextWakeAt: null }
        const res = await modelRun(turn, {
          model: config.model,
          system: systemPrompt(),
          prompt: `New mail arrived. This customer's agent is on hold (no plan covers removal), so nothing may be sent. ${waiting} verified broker ${waiting === 1 ? 'reply is' : 'replies are'} waiting: call read_inbox, then record_reply for each, then stop. Code files them and acts when work resumes.`,
          tools: wrap(HOLD_TOOLS, turn, toolCalls),
          maxSteps: Math.min(config.maxSteps, 4 + 2 * waiting),
          maxToolCalls: Math.min(config.maxSteps, 4 + 2 * waiting),
          maxCostUsd: config.maxCostUsd,
          onRejected: rejected(turn, toolCalls),
        })
        await noteStop(turn, res)
        return { userId, trigger, toolCalls, model: res.model, costUsd: res.costUsd, nextWakeAt: null }
      }

      await applyFiled(turn)
      await runDeadlines(turn)

      const models: string[] = []
      let costUsd: number | null = null
      let stoppedEarly = false
      const due = await computeDue(turn)
      const userNote = trigger.type === 'user' && !!trigger.note
      if (!ai) {
        // Over the spend cap: no model, no browser. First letters need neither (code picks the brokers and writes
        // them), so they still go out; replies, forms and opt-outs wait for room under the cap.
        const letters = due.approved ? Math.min(due.lettersLeftToday, due.notContacted + due.drafts.length) : 0
        if (letters > 0) await wrap(ALL_TOOLS.filter((t) => t.name === 'send_letters'), turn, toolCalls)[0]!.execute({ count: letters })
      } else if (hasWork(due) || userNote) {
        const res = await modelRun(turn, {
          model: config.model,
          system: systemPrompt(),
          prompt: `${describeTrigger(trigger)}\n\nWhat is due now (the same as next_steps):\n${describeDue(turn, due)}`,
          tools: wrap(ALL_TOOLS, turn, toolCalls),
          maxSteps: config.maxSteps,
          maxToolCalls: config.maxSteps,
          maxCostUsd: config.maxCostUsd,
          onRejected: rejected(turn, toolCalls),
        })
        models.push(res.model)
        costUsd = res.costUsd
        stoppedEarly = res.stop !== 'done'
        await noteStop(turn, res)
      }

      // Second reading of unclear replies by the stronger model; whatever is still unclear goes to the customer.
      const unclear = [...(turn.escalate ?? [])].filter((id) => !turn.handled.has(id))
      if (unclear.length) {
        const left = config.maxCostUsd - (costUsd ?? 0)
        if (left > 0 && !(await turn.overBudget!())) {
          turn.escalate = null
          turn.only = new Set(unclear)
          const res = await modelRun(turn, {
            model: config.modelStrong,
            system: strongSystemPrompt(),
            prompt: `Read these ${unclear.length} repl${unclear.length === 1 ? 'y' : 'ies'} again: ${unclear.join(', ')}. Call read_inbox to see them.`,
            tools: wrap(STRONG_TOOLS, turn, toolCalls),
            maxSteps: Math.min(config.maxSteps, 4 + 3 * unclear.length),
            maxToolCalls: Math.min(config.maxSteps, 4 + 3 * unclear.length),
            maxCostUsd: left,
            onRejected: rejected(turn, toolCalls),
          })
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

      // A reply read this turn may leave its request past due (an acknowledgement, then nothing): the deadline runs now.
      await runDeadlines(turn)

      // Next wake-up: soon if the model was cut short (backing off), tomorrow morning if first letters remain.
      const after = await computeDue(turn)
      let followUp: number | null = null
      if (stoppedEarly) followUp = await retryAfterEarlyStop(turn)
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
}
