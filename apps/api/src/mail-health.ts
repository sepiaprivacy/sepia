// Self mode: is the person's own mailbox working?
//
// A wrong IMAP or SMTP setting used to fail quietly: the once-a-minute mail check threw in the background, the only
// trace was a log line, and the app went on showing requests as waiting. Now the API logs in once at start-up and
// counts failed mail checks. When the mailbox does not work, a "Needs you" card says which settings to look at, and
// GET /api/health reports it (scripts/dev.sh prints it). The card closes by itself when the mailbox works again.

import type { MailProblem } from '@sepia/mail'
import { LOCAL_USER_ID, type Deps } from './wiring.ts'

export interface MailHealth {
  /** The login check of the configured mailbox; null when there is none to check (Mailpit, SES). */
  readonly check: (() => Promise<MailProblem[]>) | null
  /** null: not known yet. */
  ok: boolean | null
  checkedAt: number | null
  problems: MailProblem[]
  /** Mail checks that failed in a row. */
  pollFailures: number
}

export const MAILBOX_TASK_TITLE = 'Sepia cannot use your mailbox'
/** One failed check can be a blip (the provider restarting, the laptop waking up); three in a row is a setting. */
const FAILURES_BEFORE_CARD = 3

export function newMailHealth(check: MailHealth['check']): MailHealth {
  return { check, ok: null, checkedAt: null, problems: [], pollFailures: 0 }
}

/** What GET /api/health shows: which half fails and how, never host names, addresses or messages. */
export function mailHealthView(h: MailHealth): { ok: boolean | null; checkedAt: number | null; problems: { side: string; kind: string }[] } {
  return { ok: h.ok, checkedAt: h.checkedAt, problems: h.problems.map((p) => ({ side: p.side, kind: p.kind })) }
}

/** Log in to the mailbox once (SMTP and IMAP) and show or clear the card. Start-up calls this; it never throws. */
export async function checkMailbox(deps: Deps): Promise<void> {
  const h = deps.mailHealth
  if (!h.check) return
  try {
    await record(deps, await h.check())
  } catch (err) {
    deps.log.error('mailbox check failed', { err })
  }
}

/** Called after every mail check (runtime.ts pollMail), with the error when it failed. Never throws. */
export async function mailPolled(deps: Deps, err?: unknown): Promise<void> {
  const h = deps.mailHealth
  try {
    if (err === undefined) {
      h.pollFailures = 0
      if (h.ok !== true) await record(deps, [])
      return
    }
    h.pollFailures += 1
    if (h.pollFailures !== FAILURES_BEFORE_CARD) return
    // Ask the mailbox itself what is wrong, so the card names a setting instead of a stack trace.
    const found = h.check ? await h.check() : []
    await record(deps, found.length ? found : [{ side: 'imap', kind: 'other', message: 'Reading the mailbox keeps failing. Check the IMAP_* settings, and the log: docker compose logs api.' }])
  } catch (e) {
    deps.log.error('mailbox health update failed', { err: e })
  }
}

async function record(deps: Deps, problems: MailProblem[]): Promise<void> {
  const h = deps.mailHealth
  const was = h.ok
  h.ok = problems.length === 0
  h.checkedAt = Date.now()
  h.problems = problems
  if (h.ok) {
    if (was === false) deps.log.info('mailbox works again')
  } else {
    for (const p of problems) deps.log.error('mailbox problem', { side: p.side, kind: p.kind, message: p.message })
  }
  // The card belongs to the one local person. Other modes have no person who could fix a mail setting.
  if (deps.env.mode !== 'self') return
  const open = (await deps.store.listTasks(LOCAL_USER_ID, 'open')).filter((t) => t.title === MAILBOX_TASK_TITLE)
  if (h.ok) {
    for (const t of open) await deps.store.resolveTask(LOCAL_USER_ID, t.id, 'Working again')
    if (open.length) await deps.store.addEvent(LOCAL_USER_ID, { actor: 'system', kind: 'mailbox_ok', ref: null, summary: 'Your mailbox works again.' })
    return
  }
  if (open.length) return
  const body = `${problems.map((p) => p.message).join('\n')}\n\nFix the setting in .env and start Sepia again (scripts/dev.sh --self). Until then letters are not sent, or replies are not read. This card closes by itself when the mailbox works.`
  await deps.store.addTask(LOCAL_USER_ID, { ref: null, kind: 'question', title: MAILBOX_TASK_TITLE, body, options: [] })
  await deps.store.addEvent(LOCAL_USER_ID, { actor: 'system', kind: 'mailbox_problem', ref: null, summary: 'Sepia could not use your mailbox. See the card on your dashboard.', data: { problems: problems.map((p) => ({ side: p.side, kind: p.kind })) } })
}
