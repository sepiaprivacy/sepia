// What a person sees on a "Needs you" card and in their mailbox, so that every card can be dealt with inside the app:
// the message it is about, a page to open when there is one, choices that do something, and what happens after each.
//
// The agent and core write a card's title, text and stored options. This file decides how it is presented: which
// answers are offered (for an unclear reply, the outcomes a person can judge), which stored message belongs to it,
// and one plain sentence per answer. Answers are applied by answers.ts (letters) and people-search.ts (listings).

import { isPeopleSearchRef, linksIn, PS_REF_PREFIX } from '@sepia/agent'
import { LISTING_ANSWERS, type MessageDetail, type MessageRow, type Task } from '@sepia/contracts'
import { law, shortName, type JurisdictionId, type Request } from '@sepia/core'
import type { StoredMessage } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { aboutThem, ASKS_BIRTH_YEAR, dependentName, withoutBirthYearAsk } from './about.ts'
import { ANSWERS, REPLY_ANSWERS } from './answers.ts'
import { TURN_ON_REMOVAL } from './audit-only.ts'
import { mayAct, withdrawn } from './authorization.ts'
import { removalAccess } from './billing.ts'
import { COMPLAINT_OPTIONS, SNOOZE_DAYS } from './complaints.ts'
import { presentHandover } from './case-removal.ts'
import { isWebQuestion, WEB_ANSWERS } from './investigator.ts'
import { awaitsApproval, optOutsAwaitingApproval } from './people-search.ts'
import { siteFormLink } from './playbook.ts'
import { getSite } from './sites.ts'
import type { Vars } from './tenancy.ts'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

const plural = (n: number) => (n === 1 ? 'listing' : `${n} listings`)
const AGENT_READS = 'We read your answer and go on from there.'
const httpsOnly = (url: string | null | undefined) => (url && /^https:\/\//i.test(url) ? url : null)

/** Everything `presentTask` needs about a profile, loaded once for a whole dashboard. */
export interface CardContext {
  requests: Map<string, Request>
  mode: string
  /** The dependent's first name when this is a dependent's profile: their cards name them. Null: the person's own. */
  about: string | null
  /**
   * What still stands between "yes, that's me" and the opt-out. `withdrawn` and `person` (a managed adult said stop):
   * the answer itself is refused until that changes. `plan`, `authorization` (never signed), `approval` (self mode: the
   * first letters are not approved yet) and `audit_only`: it is kept. Null: nothing.
   */
  missing: 'authorization' | 'withdrawn' | 'plan' | 'person' | 'audit_only' | 'approval' | null
  /**
   * The id of the newest mail that came in for a request (or for a people-search listing's `ps-…` ref). Looked up
   * per card that needs it, by id only: the dashboard is polled every half minute and must never read the mailbox.
   */
  latestInbound(ref: string): Promise<string | null>
}

export async function cardContext(deps: Deps, profileId: string): Promise<CardContext> {
  const [requests, mode, customer, access] = await Promise.all([deps.store.listRequests(profileId), deps.store.peopleSearchMode(profileId), deps.store.getCustomer(profileId), removalAccess(deps, profileId)])
  const found = new Map<string, Promise<string | null>>()
  const latestInbound = (ref: string) => {
    if (!found.has(ref)) found.set(ref, deps.store.latestInboundId(profileId, ref))
    return found.get(ref)!
  }
  const missing = deps.env.auditOnly ? ('audit_only' as const) : customer?.stoppedByPersonAt != null ? ('person' as const) : withdrawn(deps, customer) ? ('withdrawn' as const) : !access.removal ? ('plan' as const) : !mayAct(deps, customer) ? ('authorization' as const) : awaitsApproval(deps, customer) ? ('approval' as const) : null
  return { requests: new Map(requests.map((r) => [r.ref, r])), mode, about: dependentName(profileId, customer?.legalName), missing, latestInbound }
}

const WHEN = { audit_only: TURN_ON_REMOVAL, approval: 'once you approve the first letters', plan: 'once you have a plan', authorization: 'once you sign the authorization', withdrawn: 'once a new authorization is signed', person: 'once they allow Sepia to act for them again' } as const

export async function presentTask(deps: Deps, profileId: string, task: Task, ctx: CardContext): Promise<Task> {
  const out = await present(deps, profileId, task, ctx)
  const request = task.ref ? ctx.requests.get(task.ref) : undefined
  const legal = request ? BROKERS.get(request.brokerId)?.name : undefined
  // The name people know a company by. The register's full one ("..., LLC and its subsidiaries and affiliates") stays
  // on the request page and in the letters.
  const plain = (t: string) => aboutThem(legal ? t.replaceAll(legal, shortName(legal)) : t, ctx.about)
  return { ...out, title: plain(out.title), body: plain(out.body) }
}

async function present(deps: Deps, profileId: string, task: Task, ctx: CardContext): Promise<Task> {
  const request = task.ref ? ctx.requests.get(task.ref) : undefined
  const broker = request ? BROKERS.get(request.brokerId) : undefined
  const out: Task = { ...task, messageId: task.messageId ?? null, link: null, outcomes: {} }
  const say = (o: Record<string, string>) => (out.outcomes = Object.fromEntries(out.options.filter((x) => o[x]).map((x) => [x, o[x]!])))

  // People-search cards belong to a listing, not a request.
  const listing = task.ref ? null : await deps.store.findListingByTask(profileId, task.id)
  if (listing) {
    const site = getSite(listing.siteId)
    const name = site?.name ?? 'the site'
    if (task.kind === 'confirm_listing') {
      // "Not me" deleted what the listing showed: there is no listing to open or look at any more.
      const gone = listing.status === 'rejected'
      // What was written on the card holds only when Sepia may act. On the free audit, or before anything is signed,
      // nothing is asked of a site yet, and the card says what is missing.
      if (ctx.missing && ctx.mode !== 'dry_run') out.body = out.body.replace(/, we ask (.+) to remove it\.$/, `, we ask $1 to remove it ${WHEN[ctx.missing]}.`)
      if (out.body.includes(ASKS_BIRTH_YEAR) && (await deps.store.getSearchHints(profileId)).birthYear) out.body = withoutBirthYearAsk(out.body)
      out.link = !gone && httpsOnly(listing.listingUrl) ? { label: `Open the listing on ${name}`, url: listing.listingUrl } : null
      say({
        [LISTING_ANSWERS.yes]: ctx.mode === 'dry_run' ? `Sepia writes down what it would send to ${name}. In test mode nothing is submitted.` : ctx.missing === 'withdrawn' || ctx.missing === 'person' ? `This answer cannot be taken now. Sepia asks ${name} to remove a listing only ${WHEN[ctx.missing]}.` : ctx.missing ? `Sepia keeps your answer. It asks ${name} to remove this listing ${WHEN[ctx.missing]}.` : `Sepia asks ${name} to remove this listing and keeps proof.`,
        [LISTING_ANSWERS.no]: 'Sepia deletes this listing and its screenshot, and does not ask about it again.',
      })
      return out
    }
    // Adding the detail starts nothing while something else is missing, like the answer above.
    if (ctx.missing && task.kind === 'add_detail') out.body = out.body.replace('your agent finishes the removal,', `your agent finishes the removal ${WHEN[ctx.missing]},`)
    const hand = await presentHandover(deps, profileId, task, listing)
    if (hand) {
      Object.assign(out, { link: hand.link, handover: hand.handover })
      say(hand.outcomes)
      return out
    }
    if (task.kind === 'verify_email') {
      out.messageId = await ctx.latestInbound(`${PS_REF_PREFIX}${listing.id}`)
      say({ [LISTING_ANSWERS.done]: `Sepia records that you confirmed the removal with ${name}. A later scan checks whether the listing is gone.` })
    } else {
      const form = site && (await siteFormLink(deps, site))
      const optOut = form ? httpsOnly(form) : null
      out.link = optOut ? { label: `Open ${name}'s opt-out page`, url: optOut } : null
      say({ [LISTING_ANSWERS.done]: `Sepia records that you sent ${name}'s opt-out yourself. A later scan checks whether the listing is gone.` })
    }
    return out
  }

  switch (task.kind) {
    case 'unclear_reply':
      if (!request || task.options.includes(ANSWERS.genuine)) {
        // Mail that failed the sender check, set aside. Reading it is safe; its links are not trusted.
        if (broker) out.body = `It names your request to ${broker.name} and did not pass the check that it came from there, so we did not act on it. Do not open links in it. If you are sure it is from ${broker.name}, say so and we read it.`
        say({ [ANSWERS.genuine]: 'We read the message, on your word. Links in it are still opened only on the company\'s own sites.', [ANSWERS.ignore]: 'Nothing happens. The message stays set aside.' })
        break
      }
      out.messageId ??= await ctx.latestInbound(request.ref)
      // The stored buttons say little about what the reply meant. Offer the outcomes a person can judge instead.
      out.options = [...Object.keys(REPLY_ANSWERS), ANSWERS.keepAsking, ANSWERS.skip]
      out.title = `We could not tell what ${broker?.name ?? 'the company'} means. Can you?`
      out.body = 'It answered your request, and the words can be read in more than one way. Read them, then say what they mean.'
      say({
        'They deleted my data': 'The request is closed as deleted.',
        'They hold nothing on me': 'The request is closed as "no record found". That is not counted as a deletion.',
        'They refused': 'We answer the refusal once. A second refusal goes into a complaint file that you can send.',
        'They want more information': 'We answer with the details you already gave, and never add new ones.',
        'They want an ID document': 'We answer that we will not send one, and ask again.',
        'They want their web form used': 'We fill in the form of the company.',
        [ANSWERS.keepAsking]: 'Nothing changes. We keep to the date and send reminders.',
        [ANSWERS.skip]: 'We stop writing to this company.',
      })
      break
    case 'form_blocked': {
      const url = httpsOnly(broker?.privacyUrl ?? broker?.website)
      out.link = url ? { label: `Open ${broker!.name}'s page`, url } : null
      say({
        [ANSWERS.submitted]: 'We mark the request as sent today and watch for the answer.',
        [ANSWERS.skip]: 'We stop writing to this company.',
        [ANSWERS.mine]: 'We stop working on this company and leave it to you.',
      })
      break
    }
    case 'verify_email':
      if (request) out.messageId ??= await ctx.latestInbound(request.ref)
      say({ [ANSWERS.confirmed]: 'We mark the request as confirmed and keep watching for the answer.', [ANSWERS.skip]: 'We stop writing to this company.' })
      break
    case 'complaint': {
      // The packet for one regulator (complaints.ts wrote the title and text). Sepia prepares the record; the person
      // files. Nothing was filed, and the card must not read as if it was.
      const packet = await deps.store.complaintForTask(profileId, task.id)
      const regulator = packet ? law(packet.jurisdiction as JurisdictionId).regulator : null
      const url = httpsOnly(regulator?.url)
      out.title = out.title.replace('complaint packet', 'complaint file')
      out.body = out.body.replace(/\b(the) packet\b/gi, '$1 file').replace('Sepia never files', 'We never file')
      out.link = url && regulator ? { label: `Open the ${regulator.name}'s complaint page`, url } : null
      say({ [COMPLAINT_OPTIONS[0]!]: 'We record that you filed it and close the requests in the file as "complaint filed".', [COMPLAINT_OPTIONS[1]!]: `Nothing is filed. The file is kept, and we ask again in ${SNOOZE_DAYS} days.` })
      break
    }
    case 'question':
      if (isWebQuestion(task)) {
        say({ [WEB_ANSWERS.yes]: 'We search there a few times and show you what we find.', [WEB_ANSWERS.no]: 'We do not search there. Everything else goes on.' })
        break
      }
      {
        const hand = task.status === 'open' ? await presentHandover(deps, profileId, task, null) : null
        if (hand) {
          Object.assign(out, { link: hand.link, handover: hand.handover })
          say(hand.outcomes)
          break
        }
      }
      out.outcomes = Object.fromEntries(task.options.map((o) => [o, AGENT_READS]))
      break
    case 'approve_first_letters': {
      const n = await optOutsAwaitingApproval(deps, profileId)
      if (n) out.body += ` This also starts the opt-out for the ${plural(n)} you said ${n === 1 ? 'is' : 'are'} you.`
      say({ Approve: `Your agent starts sending the first letters${n ? ` and the opt-out${n === 1 ? '' : 's'}` : ''}.` })
      break
    }
    default:
      break
  }
  return out
}

/** Answers `presentTask` offers in place of the stored ones, so the resolve route accepts them. */
export function acceptsAnswer(task: Task, answer: string | null): boolean {
  if (answer == null || !task.options.length) return true
  return task.options.includes(answer)
}

// ───────────── the mailbox ─────────────

/** Messages one mailbox request lists. */
export const MAILBOX_PAGE = 500

const preview = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 160)

type Requests = ReadonlyMap<string, Request>

function brokerNameFor(requests: Requests, ref: string | null): string | null {
  if (!ref) return null
  if (isPeopleSearchRef(ref)) return 'A people-search site'
  const r = requests.get(ref)
  return r ? (BROKERS.get(r.brokerId)?.name ?? null) : null
}

const toRow = (requests: Requests, m: StoredMessage): MessageRow => ({
  id: m.id,
  // A people-search confirmation is not a request: the app has no request page for it.
  ref: m.ref && !isPeopleSearchRef(m.ref) ? m.ref : null,
  broker: brokerNameFor(requests, m.ref),
  direction: m.direction,
  at: m.at,
  from: m.from,
  to: m.to,
  subject: m.subject,
  preview: preview(m.text),
  verified: m.direction === 'in' ? m.authentic === true : null,
  classifiedAs: m.classifiedAs,
})

export function cardRoutes(app: Hono<Vars>, deps: Deps) {
  const { store } = deps

  app.get('/api/tasks/:id', async (c: Context<Vars>) => {
    const profileId = c.get('profileId')
    const task = await store.getTask(profileId, c.req.param('id')!)
    if (!task) return c.json({ error: 'not_found' }, 404)
    return c.json(await presentTask(deps, profileId, task, await cardContext(deps, profileId)))
  })

  const requestsOf = async (profileId: string): Promise<Requests> => new Map((await store.listRequests(profileId)).map((r) => [r.ref, r]))

  // The profile's Sepia mailbox, newest first: letters sent, replies, people-search confirmations and mail that
  // failed the sender check. The newest MAILBOX_PAGE are listed; older mail stays on its request's page.
  app.get('/api/messages', async (c: Context<Vars>) => {
    const profileId = c.get('profileId')
    const [requests, messages] = await Promise.all([requestsOf(profileId), store.listMessages(profileId, { newestFirst: true, limit: MAILBOX_PAGE })])
    return c.json(messages.map((m) => toRow(requests, m)))
  })

  app.get('/api/messages/:id', async (c: Context<Vars>) => {
    // A button in an email opens a message of the login's own, also while the app shows somebody they manage.
    let profileId = c.get('profileId')
    let m = await store.getMessage(profileId, c.req.param('id')!)
    if (!m && c.get('userId') !== profileId) m = await store.getMessage((profileId = c.get('userId')), c.req.param('id')!)
    if (!m) return c.json({ error: 'not_found' }, 404)
    const detail: MessageDetail = { ...toRow(await requestsOf(profileId), m), text: m.text, links: linksIn({ text: m.text }).slice(0, 20) }
    return c.json(detail)
  })
}
