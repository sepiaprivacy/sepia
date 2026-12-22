// The jurisdictions we write under. Every entry is a statement about the law, and none has been signed off by a
// lawyer yet, so every row is `verified: false`. A letter under an unverified row names the law it relies on and asks;
// it quotes no section number and states no duty as fact ("you must", a deadline "of receipt", what a refusal must
// say). To verify a row: have counsel check it, then set `verified: true` with `verifiedBy` and `verifiedAt`. The
// test "no law row is verified without a named reviewer" keeps that honest.

export type JurisdictionId =
  | 'us-ca' | 'us-va' | 'us-co' | 'us-ct' | 'us-ut' | 'us-tx' | 'us-or' | 'us-mt' | 'us-ia' | 'us-in' | 'us-tn'
  | 'us-de' | 'us-nh' | 'us-nj' | 'us-ne' | 'us-md' | 'us-mn' | 'us-ky' | 'us-ri' | 'us-other'
  | 'eu' | 'uk' | 'canada'

export interface Regulator {
  /** As a label on a line of its own: "California Privacy Protection Agency". */
  name: string
  url: string
  /**
   * True when the name describes the regulator instead of naming it (which authority it is depends on the country).
   * In a sentence it then takes "my" or "your", never "the".
   */
  descriptive?: true
}

export interface Law {
  id: JurisdictionId
  place: string
  region: 'US' | 'EU' | 'UK' | 'CA'
  name: string
  short: string
  /** Where the right to delete comes from, as it may appear in a letter. */
  deleteCite: string
  /** Where the right to opt out of sale, sharing or targeted advertising comes from, if the law has one. */
  optOutCite?: string
  /** Days the business has to answer, from receipt. */
  responseDays: number
  /** Further days the business may take if it tells the person why within the first period. */
  extensionDays: number
  regulator: Regulator
  /** True when the law gives a right to delete; false means the letter is a request, not a demand. */
  binding: boolean
  /** True only when a lawyer has checked this row. Then `verifiedBy` and `verifiedAt` say who and when. */
  verified: boolean
  verifiedBy?: string
  /** ISO date. */
  verifiedAt?: string
}

const AG = (state: string, url: string): Regulator => ({ name: `${state} Attorney General`, url })

const usState = (id: JurisdictionId, place: string, name: string, short: string, deleteCite: string, regulator: Regulator, responseDays = 45): Law => ({
  id, place, region: 'US', name, short, deleteCite, optOutCite: deleteCite, responseDays, extensionDays: 45, regulator, binding: true, verified: false,
})

export const LAWS: Record<JurisdictionId, Law> = {
  'us-ca': {
    id: 'us-ca', place: 'California', region: 'US', name: 'California Consumer Privacy Act', short: 'CCPA',
    deleteCite: 'Cal. Civ. Code § 1798.105', optOutCite: 'Cal. Civ. Code § 1798.120', responseDays: 45, extensionDays: 45,
    regulator: { name: 'California Privacy Protection Agency', url: 'https://cppa.ca.gov/webapplications/complaint' }, binding: true, verified: false,
  },
  'us-va': usState('us-va', 'Virginia', 'Virginia Consumer Data Protection Act', 'VCDPA', 'Va. Code § 59.1-577', AG('Virginia', 'https://www.oag.state.va.us/consumer-protection/')),
  'us-co': usState('us-co', 'Colorado', 'Colorado Privacy Act', 'CPA', 'C.R.S. § 6-1-1306', AG('Colorado', 'https://coag.gov/file-complaint/')),
  'us-ct': usState('us-ct', 'Connecticut', 'Connecticut Data Privacy Act', 'CTDPA', 'Conn. Gen. Stat. § 42-518', AG('Connecticut', 'https://portal.ct.gov/ag/sections/privacy/the-connecticut-data-privacy-act')),
  'us-ut': usState('us-ut', 'Utah', 'Utah Consumer Privacy Act', 'UCPA', 'Utah Code § 13-61-201', { name: 'Utah Division of Consumer Protection', url: 'https://dcp.utah.gov/complaints/' }),
  'us-tx': usState('us-tx', 'Texas', 'Texas Data Privacy and Security Act', 'TDPSA', 'Tex. Bus. & Com. Code § 541.051', AG('Texas', 'https://www.texasattorneygeneral.gov/consumer-protection/file-consumer-complaint')),
  'us-or': usState('us-or', 'Oregon', 'Oregon Consumer Privacy Act', 'OCPA', 'ORS 646A.574', { name: 'Oregon Department of Justice', url: 'https://justice.oregon.gov/consumercomplaints/' }),
  'us-ia': usState('us-ia', 'Iowa', 'Iowa Consumer Data Protection Act', 'ICDPA', 'Iowa Code § 715D.3', AG('Iowa', 'https://www.iowaattorneygeneral.gov/for-consumers/file-a-consumer-complaint'), 90),
  'us-mt': usState('us-mt', 'Montana', 'Montana Consumer Data Privacy Act', 'MCDPA', 'Montana Consumer Data Privacy Act', AG('Montana', 'https://dojmt.gov/consumer/')),
  'us-in': usState('us-in', 'Indiana', 'Indiana Consumer Data Protection Act', 'INCDPA', 'Indiana Consumer Data Protection Act', AG('Indiana', 'https://www.in.gov/attorneygeneral/consumer-protection-division/')),
  'us-tn': usState('us-tn', 'Tennessee', 'Tennessee Information Protection Act', 'TIPA', 'Tennessee Information Protection Act', AG('Tennessee', 'https://www.tn.gov/attorneygeneral/working-for-tennessee/consumer-protection.html')),
  'us-de': usState('us-de', 'Delaware', 'Delaware Personal Data Privacy Act', 'DPDPA', 'Delaware Personal Data Privacy Act', { name: 'Delaware Department of Justice', url: 'https://attorneygeneral.delaware.gov/fraud/cpu/' }),
  'us-nh': usState('us-nh', 'New Hampshire', 'New Hampshire Privacy Act', 'NHPA', 'N.H. RSA 507-H', AG('New Hampshire', 'https://www.doj.nh.gov/consumer/')),
  'us-nj': usState('us-nj', 'New Jersey', 'New Jersey Data Privacy Act', 'NJDPA', 'New Jersey Data Privacy Act', { name: 'New Jersey Division of Consumer Affairs', url: 'https://www.njconsumeraffairs.gov/Pages/Consumer-Complaints.aspx' }),
  'us-ne': usState('us-ne', 'Nebraska', 'Nebraska Data Privacy Act', 'NDPA', 'Nebraska Data Privacy Act', AG('Nebraska', 'https://protectthegoodlife.nebraska.gov/')),
  'us-md': usState('us-md', 'Maryland', 'Maryland Online Data Privacy Act', 'MODPA', 'Maryland Online Data Privacy Act', AG('Maryland', 'https://www.marylandattorneygeneral.gov/Pages/CPD/default.aspx')),
  'us-mn': usState('us-mn', 'Minnesota', 'Minnesota Consumer Data Privacy Act', 'MCDPA', 'Minnesota Consumer Data Privacy Act', AG('Minnesota', 'https://www.ag.state.mn.us/Office/Complaint.asp')),
  'us-ky': usState('us-ky', 'Kentucky', 'Kentucky Consumer Data Protection Act', 'KCDPA', 'Kentucky Consumer Data Protection Act', AG('Kentucky', 'https://www.ag.ky.gov/about/Office-Divisions/OCP/Pages/default.aspx')),
  'us-ri': usState('us-ri', 'Rhode Island', 'Rhode Island Data Transparency and Privacy Protection Act', 'RIDTPPA', 'Rhode Island Data Transparency and Privacy Protection Act', AG('Rhode Island', 'https://riag.ri.gov/about-our-office/divisions-and-units/civil-division/consumer-protection')),
  'us-other': {
    id: 'us-other', place: 'Another US state', region: 'US', name: 'applicable consumer protection law', short: 'request',
    deleteCite: 'your published privacy policy and applicable consumer protection law', responseDays: 45, extensionDays: 0,
    regulator: { name: 'Federal Trade Commission', url: 'https://reportfraud.ftc.gov/' }, binding: false, verified: false,
  },
  eu: {
    id: 'eu', place: 'European Union', region: 'EU', name: 'General Data Protection Regulation', short: 'GDPR',
    deleteCite: 'Article 17 GDPR', optOutCite: 'Article 21 GDPR', responseDays: 30, extensionDays: 60,
    regulator: { name: 'National data protection authority', url: 'https://www.edpb.europa.eu/about-edpb/about-edpb/members_en', descriptive: true }, binding: true, verified: false,
  },
  uk: {
    id: 'uk', place: 'United Kingdom', region: 'UK', name: 'UK General Data Protection Regulation', short: 'UK GDPR',
    deleteCite: 'Article 17 UK GDPR', optOutCite: 'Article 21 UK GDPR', responseDays: 30, extensionDays: 60,
    regulator: { name: "Information Commissioner's Office", url: 'https://ico.org.uk/make-a-complaint/' }, binding: true, verified: false,
  },
  canada: {
    id: 'canada', place: 'Canada', region: 'CA', name: 'Personal Information Protection and Electronic Documents Act', short: 'PIPEDA',
    deleteCite: 'PIPEDA Schedule 1, Principles 4.3.8 and 4.5', responseDays: 30, extensionDays: 30,
    regulator: { name: 'Office of the Privacy Commissioner of Canada', url: 'https://www.priv.gc.ca/en/report-a-concern/' }, binding: true, verified: false,
  },
}

export function law(id: JurisdictionId): Law {
  const found = LAWS[id]
  if (!found) throw new Error(`Unknown jurisdiction: ${id}`)
  return found
}

/**
 * The regulator inside a sentence, article included: "the Colorado Attorney General", "my national data protection
 * authority". `whose` is who speaks of it: "my" in a letter, "your" in text written to the person. Write
 * "with ${regulatorIn(l, 'my')}", never "with the ${l.regulator.name}".
 */
export function regulatorIn(l: Law, whose: 'my' | 'your'): string {
  const { name, descriptive } = l.regulator
  return descriptive ? `${whose} ${name.charAt(0).toLowerCase()}${name.slice(1)}` : `the ${name}`
}

/**
 * How a letter names the law, article included: "the Colorado Privacy Act (C.R.S. § 6-1-1306)" when the row is
 * verified, "the Colorado Privacy Act" when it is not. Write "under ${citation(l)}", never "under the ${...}".
 */
export function citation(l: Law, right: 'delete' | 'optOut'): string {
  const cite = right === 'delete' ? l.deleteCite : l.optOutCite ?? l.deleteCite
  return l.verified ? `the ${l.name} (${cite})` : `the ${l.name}`
}
