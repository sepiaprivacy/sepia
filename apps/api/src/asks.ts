// What would help most right now, and why: one list, strongest first, made from gaps that are really there. docs/customer-updates.md
// "Questions in the app".
//
// - A question names what it rests on: pages we found, a site that refuses without a detail, an email that came back. Where nothing
//   found speaks for it, it is not asked, but for one: other names, which no search can show us by itself.
// - "Not now" puts it away for a month and "Do not ask again" for good. Nothing put away comes back early, is counted, or is emailed.
//   What work cannot go on without cannot be put away, and there is never more than one of each.
// - An answer about pages holds for exactly the pages that were on screen.

import type { Ask, AskAction, AskAnswerInput, AskPutAwayInput, AsksView } from '@sepia/contracts'
import { parsePlace, type PersonalFieldId } from '@sepia/core'
import type { ListingRecord } from '@sepia/db'
import { startRefusal } from './authorization.ts'
import { billingStatus } from './billing.ts'
import { cardContext, presentTask } from './cards.ts'
import { isWebQuestion, webChoice } from './investigator.ts'
import { answerListing, ConsentError, HintsRefused, NOT_SEARCHABLE, saveHints } from './people-search.ts'
import { briefOf, isMaybe, isMine, loadPages, siteName, type Pages } from './pages.ts'
import { isReviewProfile } from './review-ids.ts'
import { onboardingStep } from './views.ts'
import { Count, count, names, Num } from './voice.ts'
import type { Deps } from './wiring.ts'

const MONTH = 30 * 86_400_000
/** SearchHintsInput holds this many past cities. */
const MAX_CITIES = 10
/** Years between two people with one name before we ask whether they are two. */
const NAMESAKE_YEARS = 15

const plain = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

type Draft = Omit<Ask, 'key' | 'pages' | 'marks' | 'effectNo' | 'settles' | 'putAway'> & Partial<Pick<Ask, 'marks' | 'effectNo' | 'settles' | 'putAway'>> & { key?: string; on?: ListingRecord[] }

async function drafts(deps: Deps, login: string, p: Pages): Promise<Ask[]> {
  const { store, env } = deps
  const { profileId, customer: c, voice: v } = p
  // The person it is about said stop: only they can change that, on their own page.
  if (!c || c.stoppedByPersonAt != null) return []
  const own = login === profileId
  const [hints, tasks, notice, user, billing, web, results, membership] = await Promise.all([
    store.getSearchHints(profileId),
    store.listTasks(profileId, 'open'),
    store.getNoticeState(login),
    store.getUser(login),
    env.mode === 'self' ? null : billingStatus(deps, login, profileId),
    webChoice(deps, profileId),
    store.latestSiteResults(profileId),
    env.mode === 'self' ? null : store.membershipOf(login),
  ])
  const out: Ask[] = []
  const add = (d: Draft) => {
    const { on = [], key, ...rest } = d
    out.push({ key: key ?? d.kind, marks: [], effectNo: null, settles: on.length, putAway: ['month', 'ever'], ...rest, pages: on.map((l) => briefOf(deps, p, l)) })
  }
  const open = (label: string, path: string): AskAction => ({ type: 'open', label, path })
  const field = (f: PersonalFieldId, label: string): AskAction => ({ type: 'field', field: f, label })

  const mine = p.records.filter(isMine)
  const maybe = p.records.filter(isMaybe)
  const up = mine.filter((l) => l.status !== 'removed')
  const step = onboardingStep(c, env.mode)

  // ── 1: work stands still ──
  if (!env.auditOnly) {
    const pages = up.length ? `${Count(up.length, 'page')} ${up.length === 1 ? 'shows' : 'show'} ${v.you}, and nobody has been asked to take ${up.length === 1 ? 'it' : 'them'} down.` : 'Nobody has been written to yet.'
    if (step === 'profile') add({ kind: 'setup', rank: 1, title: v.name ? 'Tell us the full name and the place.' : 'Tell us your name and where you live.', why: 'Without them we cannot search.', effect: 'The search starts right away.', do: open('Go on', '/onboarding'), putAway: [] })
    else if (env.mode !== 'self' && c.authorizationRevokedAt != null && !c.authorization) add({ kind: 'sign', rank: 1, title: 'Read the permission and sign it again.', why: 'It was taken back, so all new work has stopped.', effect: 'Work goes on from where it stopped.', do: open('Read it and sign again', '/authorization'), putAway: [] })
    else if (!p.removal) {
      if (up.length) add({ kind: 'plan', rank: 1, title: `Have ${up.length === 1 ? 'the page' : 'the pages'} taken down.`, why: pages, effect: 'We ask each site and the companies behind them, and show you what each one did. We cannot promise that every one obeys.', settles: up.length, do: open(billing?.forSale ? 'See the plan' : 'Use a code', '/plan') })
    } else if (step === 'authorize') add({ kind: 'sign', rank: 1, title: `Sign, so that we may ask in ${v.your} name.`, why: pages, effect: 'Nothing is sent before you sign.', settles: up.length, do: open('Read and sign', '/onboarding'), putAway: [] })
    else if (step === 'mailbox' || step === 'approve') add({ kind: 'setup', rank: 1, title: 'Read the first letter, and let it go out.', why: pages, effect: 'The letters go out in daily batches, most useful first.', settles: up.length, do: open('Read the first letter', '/onboarding'), putAway: [] })
  }
  if (own && env.mode !== 'self' && notice.trouble && user) add({ kind: 'email_bounced', rank: 1, title: 'Our email does not reach you.', why: notice.trouble.why === 'bounced' ? 'The last one came back.' : 'Your mail program told us to stop.', effect: 'We try this address again with the next message.', do: { type: 'email', address: user.email }, putAway: [] })
  if (own && (billing?.status === 'billing_issue' || billing?.stillBilled?.some((x) => x.why === 'unpaid'))) add({ kind: 'payment', rank: 1, title: 'The payment for your plan did not go through.', why: billing.removal ? 'Work goes on for now, while the store tries again.' : 'Without a plan nothing more is sent.', effect: 'You change it where you bought the plan. We never see your card.', do: open('See what to do', '/plan'), putAway: [] })

  // ── 2: pages that wait for a yes ──
  const waiting = up.filter((l) => l.status === 'found')
  // Only when a yes starts something. Before that, the step above it is the one thing to do.
  if (waiting.length && p.works && p.report.mode === 'approve') {
    add({
      kind: 'approve_pages', rank: 2, on: waiting, do: { type: 'approve' }, putAway: ['month'],
      title: `${Count(waiting.length, 'page')} ${waiting.length === 1 ? 'looks' : 'look'} like ${v.you}.`,
      why: `${names(waiting.map((l) => siteName(l.siteId)))} ${new Set(waiting.map((l) => l.siteId)).size === 1 ? 'shows' : 'show'} what fits ${v.you}. We ask you before each removal.`,
      effect: 'After your yes we ask the site to take the page down, and open it again later to see whether it is gone.',
    })
  }

  // ── 3: a site refuses without a detail ──
  for (const [need, label] of [['birthYear', 'birth year'], ['birthDate', 'date of birth']] as const) {
    const on = up.filter((l) => l.status === 'manual' && l.needs === need)
    if (!on.length) continue
    const sites = [...new Set(on.map((l) => siteName(l.siteId)))]
    const one = sites.length === 1
    add({
      kind: 'site_needs', key: `site_needs:${need}`, rank: 3, on, do: field(need, label.charAt(0).toUpperCase() + label.slice(1)),
      title: `${names(sites)} ${one ? 'wants' : 'want'} ${v.your} ${label}.`,
      why: `${one ? 'It takes' : 'They take'} nobody down without one.`,
      effect: `Only ${one ? 'that site gets' : 'those sites get'} it, and the AI service that fills in ${one ? 'its form' : 'their forms'}.`,
    })
  }

  // ── 4: pages that may be theirs ──
  const known = new Set([c.city, ...(hints.pastCities ?? []).map((x) => x.city)].filter((x): x is string => !!x).map(plain))
  const groups = new Map<string, { city: string; region: string | null; on: ListingRecord[] }>()
  const rest: ListingRecord[] = []
  for (const l of maybe) {
    const places = l.locations.map(parsePlace)
    const unknown = places.some((x) => x.city && known.has(plain(x.city))) ? undefined : places.find((x) => x.city)
    if (!unknown?.city) {
      rest.push(l)
      continue
    }
    const key = `${plain(unknown.city)}|${unknown.state ?? ''}`
    const g = groups.get(key) ?? { city: titled(l.locations, unknown.city), region: unknown.state ?? null, on: [] }
    g.on.push(l)
    groups.set(key, g)
  }
  const who = (on: readonly ListingRecord[]) => {
    const l = on[0]!
    return `${/^[aeiou]/i.test(l.name) ? 'an' : 'a'} ${l.name}${on.length === 1 && l.age ? `, ${l.age}` : ''}`
  }
  const show = (on: readonly ListingRecord[]) => `${names(on.map((l) => siteName(l.siteId)))} ${new Set(on.map((l) => l.siteId)).size === 1 ? 'shows' : 'show'}`
  const them = (n: number) => (n === 1 ? 'it' : 'them')
  const until = !p.removal ? 'there is a plan' : env.mode !== 'self' && !c.authorization ? `the permission is signed${c.authorizationRevokedAt != null ? ' again' : ''}` : c.status === 'paused' ? 'you start the work again' : 'the first letters are approved'
  const takeDown = (n: number) => (p.works ? `We ask for ${n === 1 ? 'this page' : 'these pages'} to be taken down` : `We keep your answer, and nothing is sent ${p.report.mode === 'dry_run' ? 'in test mode' : `before ${until}`}`)
  for (const [key, g] of groups) {
    const n = g.on.length
    add({
      kind: 'place', key: `place:${store.askDigest(profileId, key)}`, rank: 4, on: g.on, marks: [g.city], do: { type: 'pages', place: { city: g.city, region: g.region } },
      title: `Is this ${v.you} in ${g.city}?`,
      why: `${show(g.on)} ${who(g.on)} there. ${v.name ? `We do not know of ${g.city}` : `You have not told us about ${g.city}`}, so we left ${n === 1 ? 'it' : n === 2 ? 'both' : 'them'} alone.`,
      effect: `${takeDown(n)}${p.works ? `, and search the others for ${v.you} in ${g.city}` : ''}. The sites see the city. The companies we write to do not.`,
      effectNo: `We leave ${n === 1 ? 'this page' : 'these pages'} alone and erase what we kept of ${them(n)}.`,
    })
  }
  if (rest.length) {
    const n = rest.length
    add({
      kind: 'who', rank: 4, on: rest, do: { type: 'pages', place: null },
      title: n === 1 ? `Is this ${v.you}?` : `Are these ${v.you}?`,
      why: `${show(rest)} ${who(rest)}. It could also be somebody with the same name, so we left ${them(n)} alone.`,
      effect: `${takeDown(n)}.`,
      effectNo: `We leave ${n === 1 ? 'this page' : 'these pages'} alone and erase what we kept of ${them(n)}.`,
    })
  }

  // ── 5: cards ──
  const KINDS = { form_blocked: 'browser_step', verify_email: 'browser_step', unclear_reply: 'unclear_reply', complaint: 'complaint', question: 'question' } as const
  const cards = tasks.filter((t) => t.kind in KINDS || (t.kind !== 'confirm_listing' && t.kind !== 'add_detail' && t.kind !== 'approve_first_letters'))
  const ctx = cards.length ? await cardContext(deps, profileId) : null
  for (const stored of cards) {
    // Asked below, with the rest of what can wait.
    if (isWebQuestion(stored)) continue
    const t = await presentTask(deps, profileId, stored, ctx!)
    add({
      kind: KINDS[t.kind as keyof typeof KINDS] ?? 'question', key: `task:${t.id}`, rank: 5, title: t.title, why: t.body,
      effect: t.outcomes?.[t.options[0] ?? ''] ?? '',
      settles: await store.findListingByTask(profileId, t.id) ? 1 : 0,
      do: { type: 'task', taskId: t.id, options: t.options, outcomes: t.outcomes ?? {}, handover: t.handover ?? null, link: t.link ?? null, messageId: t.messageId ?? null },
    })
  }

  // ── 6: gaps that cost results, each with what was found ──
  const pagesThat = (n: number) => `${Count(n, 'page')} that may be ${v.you}`
  const settle = (n: number) => `It can settle ${n === 1 ? 'that page' : 'those pages'} without asking you about ${them(n)}.`
  const withAge = maybe.filter((l) => l.age != null)
  if (!hints.birthYear && !hints.birthDate && withAge.length) add({ kind: 'birth_year', rank: 6, settles: withAge.length, title: `Add ${v.your} birth year.`, why: `${pagesThat(withAge.length)} ${withAge.length === 1 ? 'shows' : 'show'} an age, and we have nothing to compare it with.`, effect: settle(withAge.length), do: field('birthYear', 'Birth year') })
  const year = hints.birthYear ?? null
  const now = new Date().getUTCFullYear()
  const other = year == null || hints.sameNameRelative ? [] : maybe.filter((l) => l.age != null && plain(l.name) === plain(c.legalName ?? '') && Math.abs(now - year - l.age) >= NAMESAKE_YEARS)
  if (other.length) add({ kind: 'namesake', rank: 6, settles: other.length, title: `Does somebody in the family have the same name as ${v.you}?`, why: `${siteName(other[0]!.siteId)} shows ${who(other.slice(0, 1))}. That does not fit ${v.your} birth year.`, effect: 'Knowing that there are two keeps us from taking their page for the wrong one. We never search for them.', do: field('sameNameRelative', 'A relative with the same name') })
  const withFamily = maybe.filter((l) => l.relatives.length)
  if (!hints.relatives && withFamily.length) add({ kind: 'family', rank: 6, settles: withFamily.length, title: `Add names from ${v.your} family.`, why: `${pagesThat(withFamily.length)} ${withFamily.length === 1 ? 'names' : 'name'} relatives, and we have nobody to compare them with.`, effect: `${settle(withFamily.length)} ${web?.answer === true ? `${names(web.engines)} can see the names in a search, because you said yes to that. No company and no other site gets them.` : 'No company and no site gets the names.'}`, do: field('relatives', 'Family') })
  const withPhone = maybe.filter((l) => l.phones.length)
  if (!hints.phones && withPhone.length) add({ kind: 'phones', rank: 6, settles: withPhone.length, title: `Add a phone number ${v.name ? `${v.name} has or had` : 'you have or had'}.`, why: `${pagesThat(withPhone.length)} ${withPhone.length === 1 ? 'shows' : 'show'} a number, and we have none to compare it with.`, effect: `${settle(withPhone.length)} No company and no site gets the number.`, do: field('phones', 'Phone number') })
  const have = new Set([c.legalName ?? '', ...(hints.otherNames ?? [])].map(plain))
  const called = mine.flatMap((l) => (l.otherNames ?? []).filter((x) => !have.has(plain(x))).map((x) => ({ l, x })))
  if (called.length && (hints.otherNames?.length ?? 0) < 5) add({ kind: 'other_names', key: `other_names:${store.askDigest(profileId, called.map((x) => plain(x.x)).sort().join('|'))}`, rank: 6, on: [...new Set(called.map((x) => x.l))], marks: [...new Set(called.map((x) => x.x))], settles: 0, title: `Did ${v.you} also go by ${names(called.map((x) => x.x), 2)}?`, why: `${siteName(called[0]!.l.siteId)} gives ${v.you} that name on ${v.your} own page.`, effect: 'We would search under it too. The sites we search see it. The companies we write to do not.', do: field('otherNames', 'Another name') })
  else if (hints.otherNames === undefined && p.report.scan) add({ kind: 'other_names', rank: 6, title: `Did ${v.you} ever go by another name?`, why: 'Sites keep old names for years, and we have only searched under this one.', effect: 'We would search under that one too. The sites we search see it. The companies we write to do not.', do: field('otherNames', 'Another name') })
  const noCity = c.city || !c.legalName ? 0 : results.filter((r) => r.outcome === NOT_SEARCHABLE).length
  if (noCity) add({ kind: 'city', rank: 6, title: `Add the city ${v.name ? `${v.name} lives` : 'you live'} in.`, why: `${Count(noCity, 'site')} cannot be searched without one.`, effect: 'We search there too. The sites and the companies we write to see the city.', do: field('place', 'City') })

  // ── 7: can wait ──
  for (const e of c.knownEmails.filter((x) => x.verifiedAt == null)) add({ kind: 'confirm_email', key: `confirm_email:${store.askDigest(profileId, e.address)}`, rank: 7, title: `Confirm ${e.address}.`, why: 'It is in no letter until you open the link we sent there.', effect: e.letters === false ? 'We know then that the address is yours. It stays out of letters.' : 'New letters list it, so companies that know you only by it can find you.', do: { type: 'resend', address: e.address } })
  if (web && web.answer === null) {
    const silent = p.report.totals.sites - (p.report.totals.answered ?? 0)
    add({ kind: 'search_engines', rank: 7, title: `May we ask ${names(web.engines)} too?`, why: silent > 0 ? `${Count(silent, 'site')} gave us no answer. A search engine can show their pages.` : 'A search engine can show pages the sites do not.', effect: `${web.engines.length === 1 ? 'It sees' : 'They see'} ${v.your} name and, where it helps, cities, age and the relatives you named.`, do: { type: 'engines', engines: web.engines } })
  }
  if (own && membership?.status === 'active' && (membership.role === 'owner' || membership.role === 'admin')) {
    const invited = (await store.listMembers(membership.householdId)).filter((m) => m.status === 'invited')
    if (invited.length) add({ kind: 'invited', rank: 7, title: invited.length === 1 ? `${invited[0]!.inviteEmail ?? 'Somebody you invited'} has not joined yet.` : `${Num(invited.length)} people you invited have not joined yet.`, why: 'Nothing is done for them before they do.', effect: 'You can send the invitation again, or take it back.', do: open('See the people', '/people') })
  }
  return out.map((a, i) => ({ a, i })).sort((x, y) => x.a.rank - y.a.rank || y.a.settles - x.a.settles || x.i - y.i).map((x) => x.a)
}

/** "RENO, NV" on the page is written as the place is: the first word group that is not all capitals wins. */
function titled(locations: readonly string[], city: string): string {
  const found = locations.map((x) => x.split(',')[0]!.trim()).find((x) => plain(x) === plain(city)) ?? city
  return found === found.toUpperCase() || found === found.toLowerCase() ? found.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (x) => x.toUpperCase()) : found
}

/** Unanswered pages from which on a detail helps more than one more look. */
const MANY_MAYBES = 8

/** Only what the matching really does: a birth year rules pages out, the other details move the right ones up. */
async function narrowed(deps: Deps, profileId: string, p: Pages): Promise<string | null> {
  const n = p.records.filter(isMaybe).length
  if (n < MANY_MAYBES) return null
  const { you, your } = p.voice
  const h = await deps.store.getSearchHints(profileId)
  const year = h.birthYear || h.birthDate ? null : `${your} birth year rules out people of another age`
  const rest = [h.pastCities?.length ? null : 'cities from before', h.relatives?.length ? null : 'names of relatives', h.phones?.length ? null : 'phone numbers'].filter((x): x is string => !!x)
  const more = rest.length ? `${names(rest)} bring the pages that fit to the top` : null
  const start = `Many people share this name: ${count(n, 'page')} could be ${you}.`
  return year || more ? `${start} To narrow it down, ${[year, more].filter(Boolean).join(', and ')}.` : null
}

export async function asksView(deps: Deps, login: string, profileId: string): Promise<AsksView> {
  const [p, away] = await Promise.all([loadPages(deps, profileId), deps.store.dismissedAsks(profileId)])
  const all = await drafts(deps, login, p)
  const put = new Set(away.map((a) => a.key))
  const isAway = (a: Ask) => a.putAway.length > 0 && put.has(a.key)
  const gone = all.filter(isAway)
  return { items: all.filter((a) => !isAway(a)), away: gone.length, put: gone.map((a) => ({ key: a.key, title: a.title, ever: away.some((x) => x.key === a.key && x.until === null) })), narrow: await narrowed(deps, profileId, p) }
}

export interface AskRefusal {
  status: 403 | 404 | 409
  error: string
  message: string
}
const CHANGED: AskRefusal = { status: 409, error: 'ask_changed', message: 'These pages have changed since the question was shown. Look at it again.' }

/** "That is me", "Not me" or "I am not sure", for exactly the pages that were on screen. */
export async function answerAsk(deps: Deps, login: string, profileId: string, input: AskAnswerInput, now = Date.now()): Promise<AskRefusal | null> {
  const { store } = deps
  const ask = (await drafts(deps, login, await loadPages(deps, profileId))).find((a) => a.key === input.key)
  if (!ask || ask.do.type !== 'pages') return CHANGED
  const ids = [...new Set(input.pages)]
  if (ids.some((id) => !ask.pages.some((l) => l.listingId === id))) return CHANGED
  if (input.answer === 'unsure') {
    await store.dismissAsk(profileId, ask.key, now + MONTH)
    return null
  }
  const isMe = input.answer === 'yes'
  const stopped = isMe ? startRefusal(deps, await store.getCustomer(profileId)) : null
  if (stopped) return { status: 409, ...stopped }
  try {
    for (const id of ids) await answerListing(deps, profileId, id, isMe)
  } catch (err) {
    if (err instanceof ConsentError) return { status: 403, error: 'authorization_required', message: err.message }
    throw err
  }
  const { place } = ask.do
  // The details of the store reviewers' demo account stay as they are (review.ts).
  if (isMe && place && !isReviewProfile(profileId)) {
    const hints = await store.getSearchHints(profileId)
    const cities = hints.pastCities ?? []
    // The answer about the pages stands, whatever becomes of the city: it is only for searching the other sites.
    if (cities.length < MAX_CITIES && !cities.some((x) => plain(x.city) === plain(place.city) && (x.region ?? null) === place.region)) {
      await saveHints(deps, profileId, { pastCities: [...cities, { city: place.city, ...(place.region ? { region: place.region } : {}) }] }).catch((err) => {
        if (!(err instanceof HintsRefused)) throw err
      })
    }
  }
  return null
}

export async function putAwayAsk(deps: Deps, login: string, profileId: string, input: AskPutAwayInput, now = Date.now()): Promise<AskRefusal | null> {
  const ask = (await drafts(deps, login, await loadPages(deps, profileId))).find((a) => a.key === input.key)
  if (!ask) return { status: 404, error: 'not_found', message: 'That question is not open any more.' }
  if (!ask.putAway.includes(input.for)) return { status: 409, error: 'cannot_put_away', message: 'Work cannot go on without this, so it stays here.' }
  await deps.store.dismissAsk(profileId, ask.key, input.for === 'ever' ? null : now + MONTH)
  return null
}

