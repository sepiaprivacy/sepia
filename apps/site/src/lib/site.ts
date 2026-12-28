import { brand, PHONE_APPS, type PlanInfo, SIZES } from '@sepia/brand'

/** The app (sign in, register, dashboard). PUBLIC_APP_URL wins; otherwise the dev server or production. */
export const APP_URL = (import.meta.env.PUBLIC_APP_URL || (import.meta.env.DEV ? 'http://localhost:8081' : brand.appUrl)).replace(/\/$/, '')

/** The site's palette. Paper and a warm near-black ink, with the brand's sepia as the only accent. */
export const palette = { paper: '#F1EEE7', ink: '#1F1B18', sepia: '#8A5A3B' } as const

export const REPO_URL = 'https://github.com/sepiaprivacy/sepia'
export const SITE_URL = `https://${brand.domain}`

export const links = {
  audit: `${APP_URL}/register?intent=audit`,
  register: (plan: PlanInfo['id']) => (plan === 'self' ? REPO_URL : plan === 'free' ? `${APP_URL}/register?intent=audit` : `${APP_URL}/register?plan=${plan}`),
  /** Sign-up with the access code field open. */
  code: `${APP_URL}/register?code=`,
  signIn: `${APP_URL}/sign-in`,
  repo: REPO_URL,
}

// ── Waitlist (docs/deploy.md "Waitlist") ──
/** The API; the waitlist form posts to it. PUBLIC_API_URL wins; otherwise the dev server or production. */
export const API_URL = (import.meta.env.PUBLIC_API_URL || (import.meta.env.DEV ? 'http://localhost:8787' : `https://api.${brand.domain}`)).replace(/\/$/, '')
/** Sign-ups closed: every sign-up CTA opens the waitlist form and "Sign in" is hidden. PUBLIC_WAITLIST=false opens them. */
export const WAITLIST = import.meta.env.PUBLIC_WAITLIST !== 'false'
/**
 * Plans can be bought. Off until PUBLIC_PLANS_FOR_SALE=true (the deploy workflow sets it when the app has a store key).
 * With sign-ups open and this off, prices are shown, no button offers to sell one, and a code is the way to a plan.
 */
export const FOR_SALE = !WAITLIST && import.meta.env.PUBLIC_PLANS_FOR_SALE === 'true'
/**
 * What a plan bought on our website goes through: Stripe's Managed Payments, whose name for people is Link. Said only while
 * plans are for sale there (FOR_SALE), so nothing false is published before (docs/billing.md "Who sold it").
 */
export const LINK_TERMS = 'https://link.com/terms#sold-through-link-terms'
export const LINK_HELP = 'https://support.link.com/topics/sold-through-link'
/** Sign-ups are open and a plan comes from a code only. */
export const BY_CODE = !WAITLIST && !FOR_SALE
/** Nobody can buy a plan anywhere: not here, and there are no phone apps that sell one. */
export const NO_SALES = BY_CODE && PHONE_APPS === 'none'
/** Where a plan bought on the web is canceled, in the app's own words (apps/app/app/plan.tsx). One path on every page. */
export const CANCEL_PATH = 'Settings, Your plan, Manage or cancel subscription'
/**
 * The operator holds every letter (docs/deploy.md "Open sign-ups"). PUBLIC_LETTERS_HELD=true adds one sentence wherever
 * the site says how fast letters go out. The build cannot ask the server, so it is set and cleared with the hold.
 */
export const LETTERS_HELD = !WAITLIST && import.meta.env.PUBLIC_LETTERS_HELD === 'true'
/**
 * The search engines the hosted service asks about a person (WEB_SEARCH_ENGINES on the server, as people know them:
 * "Google,Startpage"). Empty while WEB_SEARCH is off: the pages then say nothing about it. Set it and publish the pages
 * before the server's switch goes on.
 */
export const WEB_SEARCH_ENGINES: string[] = (import.meta.env.PUBLIC_WEB_SEARCH_ENGINES ?? '').split(',').map((s: string) => s.trim()).filter(Boolean)
export const LETTERS_HELD_LINE = 'Letters to brokers have not started yet. Once they do, yours go out by themselves.'

/**
 * Attributes for a sign-up CTA (spread onto the <a>). Open: the app's register link. Waitlist: the /waitlist page,
 * which components/Waitlist.astro opens as a dialog instead when JavaScript runs. `source` says where it was clicked.
 */
export function cta(source: string, plan?: PlanInfo['id']): Record<string, string> {
  if (BY_CODE && plan === 'sepia') return { href: links.code }
  if (!WAITLIST || plan === 'self') return { href: plan ? links.register(plan) : links.audit }
  return { href: `/waitlist${plan ? `?plan=${plan}` : ''}`, 'data-waitlist': source, ...(plan ? { 'data-plan': plan } : {}) }
}

/** The label for a sign-up CTA: while the waitlist is on, a button says what it opens. */
export const ctaLabel = (open: string, waitlist = 'Join the waitlist') => (WAITLIST ? waitlist : open)

/** The label on a plan's button. A plan nobody can buy yet is not offered: its button asks for the code instead. */
export const planCta = (p: PlanInfo) => ctaLabel(BY_CODE && p.id === 'sepia' ? 'I have a code' : p.cta)

/** For search engines: a plan is in stock only when somebody can really have it now. */
export const availability = (p: PlanInfo) => `https://schema.org/${WAITLIST ? 'PreOrder' : FOR_SALE || p.id === 'free' || p.id === 'self' ? 'InStock' : 'OutOfStock'}`

export const nav = [
  { href: '/how-it-works', label: 'How it works' },
  { href: '/pricing', label: 'Pricing' },
  { href: '/security', label: 'Security' },
  { href: '/self-host', label: 'Self-host' },
  { href: '/blog', label: 'Blog' },
]

/** "$69/year" -> 69, "$0" / "Free" -> 0. For JSON-LD offers. */
export function yearlyPrice(p: PlanInfo): number {
  const m = p.price.match(/\$([\d.]+)/)
  return m ? Number(m[1]) : 0
}

/** For search engines: one offer for each number of people the plan is sold for, and one for each of the others. */
export const offersOf = (p: PlanInfo, url: string) =>
  (p.id === 'sepia' ? SIZES.map((s) => ({ name: `${p.name}, ${s.people === 1 ? 'one person' : `${s.people} people`}`, price: s.usd })) : [{ name: p.name, price: yearlyPrice(p) }]).map((o) => ({ '@type': 'Offer', ...o, priceCurrency: 'USD', url, availability: availability(p), ...(o.price > 0 ? { priceSpecification: { '@type': 'UnitPriceSpecification', price: o.price, priceCurrency: 'USD', unitText: 'YEAR' } } : {}) }))

export const fmt = (n: number) => n.toLocaleString('en-US')
