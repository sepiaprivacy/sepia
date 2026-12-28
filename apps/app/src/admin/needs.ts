import type { AdminOverview, AdminSite } from '@sepia/contracts'
import type { Said } from './say'
import { brokeLately, inTrouble } from './sites'
import { ago, clock, count, date, nf, startOfDay, usd } from './words'

// What the health check found, for the person who runs this alone: only what they can do something about, each with what
// happened, why it matters and one thing to do. The rest of what the check says is on the page of its own already.

export interface Need {
  id: string
  what: string
  why: string
  /** One thing to do. null: hand the details to whoever looks after the server. */
  go: { to: string; label: string } | null
  /** The check's own words, with the numbers and the commands. */
  details: string
  /** Nothing is broken now: it waits for the owner, or will break. */
  calm?: true
}

type Alert = NonNullable<AdminOverview['alerts']['list']>[number]
type Words = Pick<Need, 'what' | 'why' | 'calm'> & { go?: Need['go']; /** For the copied text, where the check itself says less. */ fix?: string }

/** Said on the page in another way: sites that changed, a hold somebody set, and limits that did what they are for. */
const ELSEWHERE = new Set(['sites_changed', 'outbound_paused', 'spend_stop'])
/** The worst first: nobody can sign in, data may be lost, all work stands still, some work fails, something waits. */
const WORST = ['mail_refused', 'unknown', 'disk_full', 'backup_failed', 'backup_stale', 'browser_down', 'ai_failing', 'tick_missed', 'cases_stuck', 'waiting_', 'stuck_', 'web_sale_not_managed', 'refund_still_renews', 'letters_failing', 'inbound_silent', 'delivery_silent', 'errors_logged', 'jobs_failed', 'many_sites', 'mail_plan', 'turn_budget', 'web_sales_unchecked', 'requests_stuck', 'listings_failed', 'senders_waiting']
const rank = (n: Need) => (WORST.findIndex((w) => n.id.startsWith(w)) + WORST.length + 1) % (WORST.length + 1)

/** ", the oldest for 4 days". */
const oldest = (at: number | null, now: number) => {
  const days = at === null ? 0 : Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000)
  return days > 1 ? `, the oldest for ${days} days` : ''
}
/** So many sites at once are hardly the sites. */
const MANY = 5

const lastBackup = (o: AdminOverview) => (o.backup.lastGoodAt === null ? 'There is no good one on record. If the database breaks, everything is lost.' : `The last good one is from ${date(o.backup.lastGoodAt, o.now)}, ${clock(o.backup.lastGoodAt)}. If the database breaks, everything after that is lost.`)

const WORDS: Record<string, (o: AdminOverview) => Words> = {
  mail_refused: () => ({ what: 'The mail provider refuses our email.', why: 'Nobody new can sign in, because the links do not arrive, and no letter goes out. Raise the plan there, or ask them to unblock the account.', fix: 'In the mail provider’s account: is it blocked, or is its monthly limit reached? Raise the plan or ask their support to unblock it. It clears by itself with the next email that goes out.' }),
  mail_plan: (o) => ({
    what: o.email.plan ? `${nf(o.email.month)} of this month’s ${nf(o.email.plan)} emails are used.` : 'This month’s email is nearly used up.',
    why: `${o.letters.state === 'waiting' ? 'Letters to brokers wait now' : 'News to customers waits now, and letters to brokers wait soon'}, so that sign-in links still go out. Move to a bigger plan at the mail provider, or wait until the month ends.`,
    fix: 'Raise the plan at the mail provider, then set MAIL_PLAN_PER_MONTH on the server to the new number and restart the API.',
    calm: true,
  }),
  letters_failing: (o) => ({ what: o.letters.failedToday ? `${nf(o.letters.failedToday)} ${o.letters.failedToday === 1 ? 'letter' : 'letters'} could not be sent today.` : 'Letters could not be sent in the last day.', why: 'Those brokers have not heard from us. If it goes on, something is wrong at the mail provider.', go: { to: '/admin/activity?q=letters', label: 'See which ones' } }),
  ai_failing: () => ({ what: 'AI calls are failing.', why: 'Replies are not read and forms are not filled in, for anybody. Most of all look if the account at the model provider has money left.' }),
  jobs_failed: () => ({ what: 'Some work was given up after several tries.', why: 'It is not tried again by itself, so somebody may be waiting for it.' }),
  tick_missed: () => ({ what: 'The daily run did not happen.', why: 'Until it runs, no customer gets a letter or a reminder. Restart the API first.' }),
  cases_stuck: () => ({ what: 'The search for listings has stopped for some customers.', why: 'Their cases have run longer than they may and nothing moves them on, so nothing is found or removed there. Restart the API first.' }),
  turn_budget: () => ({ what: 'The agent keeps hitting its cost limit.', why: 'It tries again every hour, so this costs money until somebody looks at it.' }),
  errors_logged: () => ({ what: 'The server is logging errors.', why: 'Something may be broken that nothing else here shows.' }),
  inbound_silent: () => ({ what: 'No replies from brokers come in.', why: 'Letters go out, and the answers get lost on the way back.' }),
  delivery_silent: () => ({ what: 'We no longer hear which letters arrived.', why: 'A letter that bounces goes unnoticed until the mail provider’s reports come in again.' }),
  backup_failed: (o) => ({ what: 'The last backup failed.', why: lastBackup(o) }),
  backup_stale: (o) => ({ what: 'The nightly backup is missing.', why: lastBackup(o) }),
  browser_down: () => ({ what: 'The browser service is down.', why: 'No site can be searched and no form sent until it is restarted.', fix: 'On the server: restart the browser container and look at its log.' }),
  disk_full: () => ({ what: 'The server’s disk is nearly full.', why: 'The database stops when it is full.' }),
  requests_stuck: ({ waits: { stuck }, now }) => ({ what: `${stuck.n ? count(stuck.n, 'request') : 'Requests'} ${stuck.n === 1 ? 'is' : 'are'} stuck${oldest(stuck.oldestAt, now)}.`, why: 'Sepia could not finish them and does not try again by itself. The customers were told that we are looking.', go: { to: '/admin/customers?show=stuck', label: 'See whose they are' }, calm: true }),
  senders_waiting: () => ({ what: 'Replies are held until you say if we can trust the sender.', why: 'They came from an address we do not know for that broker. Until you decide, those requests stand still.', calm: true }),
  listings_failed: ({ waits: { gaveUp }, now }) =>
    gaveUp.n
      ? { what: `Sepia gave up on ${count(gaveUp.n, 'removal')}${oldest(gaveUp.oldestAt, now)}.`, why: 'The people-search sites did not take them, and Sepia does not try again by itself. The customers were told that we are looking.', go: { to: '/admin/customers?show=gave_up', label: 'See whose they are' }, calm: true }
      : { what: 'A removal was sent long ago, and the listing is still there.', why: 'The site took the request, and nothing shows that it did it.', calm: true },
  web_sale_not_managed: () => ({ what: 'The website has stopped selling plans.', why: 'A sale went through in a way that leaves its sales tax to us, so nothing more is sold there until that is settled.' }),
  web_sales_unchecked: () => ({ what: 'Web sales cannot be checked.', why: 'Stripe does not answer us, so nobody sees who owes the sales tax. The key may have expired.' }),
  refund_still_renews: () => ({ what: 'A refunded plan will charge the card again.', why: 'The money went back, and the subscription was not canceled. Cancel it in Stripe.', go: { to: 'https://dashboard.stripe.com/subscriptions', label: 'Open Stripe' } }),
}
/** Two ids name the queue they are about. */
const STARTS: [string, Words][] = [
  ['stuck_', { what: 'A piece of work has been running for hours.', why: 'It probably hangs, and what comes after it waits. Restarting the API starts it again.' }],
  ['waiting_', { what: 'Work is waiting and nothing picks it up.', why: 'Searches or letters stand still for customers. Restart the API first.' }],
]

function word(a: Alert, o: AdminOverview): Need {
  const w = Object.hasOwn(WORDS, a.id) ? WORDS[a.id]!(o) : STARTS.find(([s]) => a.id.startsWith(s))?.[1]
  // One this version does not know is shown as the server says it.
  return w ? { id: a.id, what: w.what, why: w.why, go: w.go ?? null, details: [a.title, a.detail, w.fix].filter(Boolean).join('\n'), ...(w.calm ? { calm: true as const } : {}) } : { id: a.id, what: a.title.replace(/\.?$/, '.'), why: a.detail, go: null, details: `${a.title}\n${a.detail}` }
}

export function needsOf(o: AdminOverview, sites: readonly AdminSite[] = []): Need[] {
  const list = o.alerts.list ?? []
  const has = (id: string) => list.some((a) => a.id === id)
  const fresh = sites.filter((s) => inTrouble(s) && brokeLately(s, o.now)).length
  // The state of the letters is read afresh, the health check once a minute at most.
  const early: Alert[] = [
    ...(o.letters.state === 'refused' && !has('mail_refused') ? [{ id: 'mail_refused', title: 'The mail provider refuses to send our email', detail: '' }] : []),
    ...(o.letters.state === 'waiting' && !has('mail_plan') ? [{ id: 'mail_plan', title: 'The email plan is nearly used up', detail: '' }] : []),
  ]
  const all: Need[] = [
    ...(o.alerts.list ? [] : [{ id: 'unknown', what: 'The health check did not finish.', why: 'Until it does, nobody notices when something breaks.', go: null, details: 'The admin panel could not run the health check. The API log says why.' }]),
    ...[...early, ...list].filter((a) => !ELSEWHERE.has(a.id)).map((a) => word(a, o)),
    ...(fresh >= MANY ? [{ id: 'many_sites', what: `${fresh} sites stopped working at once.`, why: 'That is more likely our own browser or network than the sites.', go: { to: '/admin/sites', label: 'See the sites' }, details: '' }] : []),
  ]
  return all.sort((a, b) => rank(a) - rank(b))
}

/** The daily stop goes by the UTC day. */
const midnight = (o: AdminOverview) => clock((Math.floor(o.now / 86_400_000) + 1) * 86_400_000)
/** All AI work stands still until the next day. null: it does not. */
export const aiStop = (o: AdminOverview): Said | null => (o.ai.stopUsd && o.ai.todayUsd >= o.ai.stopUsd ? { lead: `AI work has stopped until ${midnight(o)}.`, more: `It reached today’s limit of ${usd(o.ai.stopUsd)}. Letters still go out.` } : null)

const CLOSE = 0.75
/** Limits that are close or were reached. What a need names already is left out. */
export function limitsSaid(o: AdminOverview, needs: readonly Need[]): { id: string; text: string; to?: string }[] {
  const { email, ai } = o
  const stop = aiStop(o)
  return [
    ...(email.plan && email.month >= email.plan * CLOSE && !needs.some((n) => n.id === 'mail_plan') ? [{ id: 'email', text: `${nf(email.month)} of this month’s ${nf(email.plan)} emails are used.` }] : []),
    ...(stop ? [{ id: 'ai_stop', text: `${stop.lead} ${stop.more}` }] : ai.stopUsd && ai.todayUsd >= ai.stopUsd * CLOSE ? [{ id: 'ai', text: `AI work has cost ${usd(ai.todayUsd)} today. At ${usd(ai.stopUsd)} it stops until ${midnight(o)}.` }] : []),
    ...(o.alerts.list?.some((a) => a.id === 'spend_stop') ? [{ id: 'spend_stop', text: 'Some customers reached their own AI limit. Their letters still go out.', to: '/admin/customers?work=ai_waits' }] : []),
  ]
}

/** When we last looked, and the last backup. For somebody who wants to be sure. */
export const checkedSaid = (o: AdminOverview): string => [o.alerts.list ? `Checked ${ago(o.alerts.checkedAt, o.now)}.` : '', o.backup.lastGoodAt !== null ? `Last backup ${ago(o.backup.lastGoodAt, o.now)}.` : ''].filter(Boolean).join(' ')
