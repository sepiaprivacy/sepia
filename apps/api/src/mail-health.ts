// Self mode: is the person's own mailbox working?
//
// A wrong IMAP or SMTP setting used to fail quietly: the once-a-minute mail check threw in the background, the only
// trace was a log line, and the app went on showing requests as waiting. Now the API logs in once at start-up and
// counts failed mail checks. When the mailbox does not work, a "Needs you" card says which settings to look at, and
// GET /api/health reports it (scripts/dev.sh prints it).
//
// Two rules keep the card honest. A mail check that succeeds proves reading (IMAP) only, so a sending (SMTP) problem
// stays until a login check passes. And the card can be tapped away, so it is put back while the mailbox is broken.

import type { MailProblem } from '@sepia/mail'
import { ensureLocalUser, LOCAL_USER_ID, type Deps } from './wiring.ts'

export interface MailHealth {
  /** The login check of the configured mailbox; null when there is none to check (Mailpit, SES). */
  readonly check: (() => Promise<MailProblem[]>) | null
  /** null: not known yet. */
  ok: boolean | null
  checkedAt: number | null
  problems: MailProblem[]
  /** When the login check last ran. */
  loginAt: number | null
  /** Mail checks that failed in a row. */
  pollFailures: number
}

export const MAILBOX_TASK_TITLE = 'Sepia cannot use your mailbox'
/** One failed check can be a blip (the provider restarting, the laptop waking up); three in a row is a setting. */
const FAILURES_BEFORE_CARD = 3
/** While something is wrong, log in again this often, not every minute: providers lock out a client that hammers them. */
const RECHECK_MS = 15 * 60_000
const READING_FAILS: MailProblem = { side: 'imap', kind: 'other', message: 'Reading the mailbox keeps failing. Check the IMAP_* settings, and the log: docker compose logs api.' }

export function newMailHealth(check: MailHealth['check']): MailHealth {
  return { check, ok: null, checkedAt: null, problems: [], loginAt: null, pollFailures: 0 }
}

/** What GET /api/health shows: which half fails and how, never host names, addresses or messages. */
export function mailHealthView(h: MailHealth): { ok: boolean | null; checkedAt: number | null; problems: { side: string; kind: string }[] } {
  return { ok: h.ok, checkedAt: h.checkedAt, problems: h.problems.map((p) => ({ side: p.side, kind: p.kind })) }
}

/** Log in to the mailbox (SMTP and IMAP) and show or clear the card. Start-up calls this; it never throws. */
export async function checkMailbox(deps: Deps): Promise<void> {
  const h = deps.mailHealth
  if (!h.check) return
  try {
    await record(deps, await login(h))
  } catch (err) {
    deps.log.error('mailbox check failed', { err })
  }
}

/** Called after every mail check (runtime.ts pollMail), with the error when it failed. Never throws. */
export async function mailPolled(deps: Deps, err?: unknown): Promise<void> {
  const h = deps.mailHealth
  try {
    if (err === undefined) {
      const wasFailing = h.problems.some((p) => p.side === 'imap')
      h.pollFailures = 0
      // The start-up login has not answered yet. Reading works, but that says nothing about sending: stay unknown.
      if (h.ok === null && h.check) return
      // Reading works. A sending problem is not cleared by that: it stays until a login passes. Log in again when
      // reading just came back (the network returned, so sending may have too) and every RECHECK_MS after that.
      const smtp = h.problems.filter((p) => p.side === 'smtp')
      await record(deps, smtp.length && (wasFailing || loginDue(h)) ? await login(h) : smtp)
      return
    }
    h.pollFailures += 1
    if (h.pollFailures < FAILURES_BEFORE_CARD) return
    // Ask the mailbox itself what is wrong, so the card names a setting instead of a stack trace. Every later
    // failed check goes through record() too: it puts the card back if the person tapped it away.
    const found = h.check && (h.pollFailures === FAILURES_BEFORE_CARD || loginDue(h)) ? await login(h) : h.problems
    await record(deps, found.some((p) => p.side === 'imap') ? found : [...found, READING_FAILS])
  } catch (e) {
    deps.log.error('mailbox health update failed', { err: e })
  }
}

const loginDue = (h: MailHealth) => h.check !== null && Date.now() - (h.loginAt ?? 0) >= RECHECK_MS

async function login(h: MailHealth): Promise<MailProblem[]> {
  h.loginAt = Date.now()
  return h.check!()
}

async function record(deps: Deps, problems: MailProblem[]): Promise<void> {
  const h = deps.mailHealth
  const was = h.ok
  const changed = was === null || JSON.stringify(problems) !== JSON.stringify(h.problems)
  h.ok = problems.length === 0
  h.checkedAt = Date.now()
  h.problems = problems
  // This runs every minute while the mailbox is broken: log when something changed, not every time.
  if (changed && h.ok && was === false) deps.log.info('mailbox works again')
  if (changed) for (const p of problems) deps.log.error('mailbox problem', { side: p.side, kind: p.kind, message: p.message })
  // The card belongs to the one local person. Other modes have no person who could fix a mail setting.
  if (deps.env.mode !== 'self' || (h.ok && !changed)) return
  // The check can run before anything else has (a fresh install): the store accepts no card for a profile it has not got.
  await ensureLocalUser(deps)
  const open = (await deps.store.listTasks(LOCAL_USER_ID, 'open')).filter((t) => t.title === MAILBOX_TASK_TITLE)
  if (h.ok) {
    for (const t of open) await deps.store.resolveTask(LOCAL_USER_ID, t.id, 'Working again')
    if (open.length) await deps.store.addEvent(LOCAL_USER_ID, { actor: 'system', kind: 'mailbox_ok', ref: null, summary: 'Your mailbox works again.' })
    return
  }
  if (open.length && !changed) return
  // No card (first time, or the person tapped "Got it"), or a card that names what was wrong before.
  for (const t of open) await deps.store.resolveTask(LOCAL_USER_ID, t.id, 'Updated')
  const body = `${problems.map((p) => p.message).join('\n')}\n\nFix the setting in .env and start Sepia again (scripts/dev.sh --self). Until then letters are not sent, or replies are not read. This card stays while the mailbox does not work, and closes by itself when it does.`
  await deps.store.addTask(LOCAL_USER_ID, { ref: null, kind: 'question', title: MAILBOX_TASK_TITLE, body, options: [] })
  if (changed) await deps.store.addEvent(LOCAL_USER_ID, { actor: 'system', kind: 'mailbox_problem', ref: null, summary: 'Sepia could not use your mailbox. See the card on your dashboard.', data: { problems: problems.map((p) => ({ side: p.side, kind: p.kind })) } })
}
