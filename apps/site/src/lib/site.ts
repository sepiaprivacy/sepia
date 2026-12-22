import { brand, PLANS, type PlanInfo } from '@sepia/brand'

/** The app (sign in, register, dashboard). PUBLIC_APP_URL wins; otherwise the dev server or production. */
export const APP_URL = (import.meta.env.PUBLIC_APP_URL || (import.meta.env.DEV ? 'http://localhost:8081' : brand.appUrl)).replace(/\/$/, '')

/** The site's palette. Paper and a warm near-black ink, with the brand's sepia as the only accent. */
export const palette = { paper: '#F1EEE7', ink: '#1F1B18', sepia: '#8A5A3B' } as const

export const REPO_URL = 'https://github.com/sepiaprivacy/sepia'
export const SITE_URL = `https://${brand.domain}`

export const links = {
  audit: `${APP_URL}/register?intent=audit`,
  register: (plan: PlanInfo['id']) => (plan === 'self' ? REPO_URL : plan === 'free' ? `${APP_URL}/register?intent=audit` : `${APP_URL}/register?plan=${plan}`),
  signIn: `${APP_URL}/sign-in`,
  repo: REPO_URL,
}

// ── Waitlist (docs/deploy.md "Waitlist") ──
/** The API; the waitlist form posts to it. PUBLIC_API_URL wins; otherwise the dev server or production. */
export const API_URL = (import.meta.env.PUBLIC_API_URL || (import.meta.env.DEV ? 'http://localhost:8787' : `https://api.${brand.domain}`)).replace(/\/$/, '')
/** Sign-ups closed: every sign-up CTA opens the waitlist form and "Sign in" is hidden. PUBLIC_WAITLIST=false opens them. */
export const WAITLIST = import.meta.env.PUBLIC_WAITLIST !== 'false'

/**
 * Attributes for a sign-up CTA (spread onto the <a>). Open: the app's register link. Waitlist: the /waitlist page,
 * which components/Waitlist.astro opens as a dialog instead when JavaScript runs. `source` says where it was clicked.
 */
export function cta(source: string, plan?: PlanInfo['id']): Record<string, string> {
  if (!WAITLIST || plan === 'self') return { href: plan ? links.register(plan) : links.audit }
  return { href: `/waitlist${plan ? `?plan=${plan}` : ''}`, 'data-waitlist': source, ...(plan ? { 'data-plan': plan } : {}) }
}

/** The label for a sign-up CTA: while the waitlist is on, a button says what it opens. */
export const ctaLabel = (open: string, waitlist = 'Join the waitlist') => (WAITLIST ? waitlist : open)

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

/** "or $8/month" -> "$8/month", for the monthly line. */
export const monthly = (p: PlanInfo) => p.priceNote.replace(/^or\s+/, '')

export const paidPlans = PLANS.filter((p) => p.id === 'sepia' || p.id === 'family')

export const fmt = (n: number) => n.toLocaleString('en-US')
