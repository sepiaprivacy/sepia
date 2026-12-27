// What is left after somebody deletes their account: one list for the page in the app (apps/app/app/delete-account.tsx) and
// the page both stores link to (apps/site/src/pages/delete-account.astro), so the two cannot say different things. What
// happens is in apps/api/src/account.ts; the privacy policy says it in section 7.

export interface Kept {
  id: 'requests' | 'backups' | 'mailbox' | 'code' | 'count' | 'others'
  what: string
  text: string
}

export const KEPT: readonly Kept[] = [
  { id: 'requests', what: 'Requests already sent', text: 'they cannot be recalled. Brokers keep their own record of them.' },
  { id: 'backups', what: 'Backups', text: 'the last encrypted copies expire within about 30 days. They are never restored for one person.' },
  { id: 'mailbox', what: 'Your old Sepia mailbox address', text: 'a scrambled, one-way record of it for up to a year, so nobody else is ever given it.' },
  { id: 'code', what: 'An access code you used', text: 'a scrambled record that it was used, for as long as the code works.' },
  { id: 'count', what: 'A count', text: 'how much was deleted and when, with nothing that points to you, and records the law makes us keep, such as those of a payment.' },
  { id: 'others', what: 'What other companies hold', text: 'the companies that carried our email or your payment keep their own records.' },
]
