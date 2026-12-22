// The facts the privacy policy and terms share: who the contract is with, where legal notices go and from when the
// text applies. They are never typed into the repo. The build reads them from the environment:
//
//   PUBLIC_LEGAL_ENTITY     the legal entity that runs the hosted service, e.g. "Example Labs LLC"
//   PUBLIC_LEGAL_ADDRESS    its postal address for legal notices, on one line
//   PUBLIC_LEGAL_EFFECTIVE  the day this text takes effect, YYYY-MM-DD
//
// While the waitlist is on (nobody can sign up) the pages may be built without them and say so in a notice. With
// sign-ups open (PUBLIC_WAITLIST=false) a build without all three fails: nobody signs terms that name no company.

import { WAITLIST } from './site'

export interface LegalFacts {
  entity: string
  address: string
  /** "January 15, 2027", or empty. */
  effective: string
  email: string
  /** All three are set: the pages are a contract with a named company. */
  complete: boolean
}

type Env = Record<string, string | boolean | undefined>
const text = (v: string | boolean | undefined) => (typeof v === 'string' ? v.trim() : '')

/**
 * Reads the legal facts for a build. Throws when sign-ups are open and one is missing (`dev` is the local dev server,
 * which only ever shows the notice), and whenever the date is not a real YYYY-MM-DD day.
 */
export function legalFacts(env: Env, { waitlist, dev = false }: { waitlist: boolean; dev?: boolean }): LegalFacts {
  const entity = text(env.PUBLIC_LEGAL_ENTITY)
  const address = text(env.PUBLIC_LEGAL_ADDRESS)
  const day = text(env.PUBLIC_LEGAL_EFFECTIVE)
  let effective = ''
  if (day) {
    const t = Date.parse(`${day}T00:00:00Z`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day) throw new Error(`PUBLIC_LEGAL_EFFECTIVE must be a date like 2027-01-15, not "${day}".`)
    effective = new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  }
  const missing = [!entity && 'PUBLIC_LEGAL_ENTITY', !address && 'PUBLIC_LEGAL_ADDRESS', !effective && 'PUBLIC_LEGAL_EFFECTIVE'].filter((m): m is string => !!m)
  if (missing.length && !waitlist && !dev) {
    throw new Error(
      `Sign-ups are open (PUBLIC_WAITLIST=false) but the terms and privacy policy would name no ${missing.length === 3 ? 'company, address or date' : 'complete legal identity'}. ` +
        `Set ${missing.join(', ')} for the site build (docs/deploy.md "Legal identity"), or build with PUBLIC_WAITLIST=true.`,
    )
  }
  return { entity, address, effective, email: 'privacy@sepiaprivacy.com', complete: missing.length === 0 }
}

export const legal = legalFacts(import.meta.env, { waitlist: WAITLIST, dev: import.meta.env.DEV === true })

/** Who "we" is. Without an entity the pages do not pretend the brand is a company. */
export const operator = legal.entity ? `${legal.entity}, which operates Sepia Privacy` : 'the company that will operate Sepia Privacy (it is named here before sign-ups open)'

/** Whether a lawyer has signed the law table and the legal copy (one switch, shared with the app). */
export { COUNSEL_REVIEWED } from '@sepia/brand'
