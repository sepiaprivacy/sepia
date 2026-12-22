// What the security page says about stored data and outside companies, as data, so the page and its test read one
// list. Each line was checked against the code named beside it. When the code changes (a column gets encrypted, a
// provider is added), change the line in the same commit. test/honesty.test.ts sorts every text and JSON column of the
// schema under one of these lines (test/stored-columns.ts) and fails on a column or a credential nobody has placed.
import { SIGN_IN_EMAIL_IN_LETTERS } from './audit'

/** Encrypted by the application (AES-256-GCM, packages/db/src/crypto.ts) before it reaches the database or storage. */
export const encrypted: { what: string; where: string }[] = [
  { what: 'Your legal name, city and state', where: 'packages/db/src/store.ts (customers)' },
  { what: 'The email addresses on your profile', where: 'packages/db/src/store.ts (knownEmails)' },
  { what: 'The name you signed your authorization with', where: 'packages/db/src/store.ts (authorization.signedName)' },
  { what: 'Optional matching details: birth year or date, other names, past cities, relatives’ names, phone numbers', where: 'packages/db/src/people-search.ts (hints)' },
  { what: 'The subject and text of every letter and every reply, and the line the agent quoted from a reply', where: 'packages/db/src/store.ts (messages)' },
  { what: 'People-search listings: the details read from a listing, its address, and scan and opt-out notes', where: 'packages/db/src/people-search.ts' },
  { what: 'Files: our copy of each raw email, and every screenshot', where: 'packages/db/src/store.ts (files.put)' },
  { what: 'Your household’s name, and the address an invitation was sent to', where: 'packages/db/src/households.ts' },
  { what: 'Your waitlist email address, and the IP address and browser recorded with your product-updates choice', where: 'packages/db/src/waitlist.ts, packages/db/src/marketing.ts' },
]

/** Stored readable by anyone who can read the database or a backup of it. Disk and bucket encryption still apply. */
export const notEncrypted: { what: string; where: string }[] = [
  { what: 'Your sign-in email address', where: 'packages/db/src/auth-schema.ts (user.email)' },
  { what: 'If you sign in with Google: the name and picture link Google gives us, and Google’s sign-in tokens', where: 'packages/db/src/auth-schema.ts (user, account)' },
  { what: 'The IP address and browser of each sign-in session, and of your signed authorization', where: 'packages/db/src/auth-schema.ts (session), packages/db/src/store.ts (authorization)' },
  { what: 'Your Sepia mailbox address, which starts with the first two words of your name, and the from and to addresses of each message', where: 'apps/api/src/onboarding.ts, packages/db/src/store.ts' },
  { what: '“Needs you” cards and your answers. A card about a listing can show the listing’s name, age and cities, and why it matched', where: 'packages/db/src/store.ts (tasks)' },
  { what: 'The activity log, which can hold short quotes from broker replies', where: 'packages/db/src/store.ts (events)' },
  { what: 'Notes from web-form attempts, and the address the form ended on', where: 'packages/db/src/store.ts (form runs)' },
  { what: 'Where you live as a country and a law (for example “California”), which brokers were written to, request statuses and dates, what kind of answer each reply was, your plan, household roles, and notification tokens', where: 'packages/db/src/schema.ts' },
  { what: 'Which people-search sites were searched, which of them showed a listing and its status. What the listing says is encrypted', where: 'packages/db/src/schema.ts (people_search tables)' },
  { what: 'When each address on your profile was confirmed, your product-updates choice with the wording you saw, and which product emails were sent to you', where: 'packages/db/src/schema.ts (customers, marketing tables)' },
]

/** Every outside company that receives customer data from the hosted service, what it gets and why. */
export const recipients: { who: string; gets: string; why: string }[] = [
  {
    who: 'Data brokers, people-search sites and the vendors that run their request forms',
    gets: `Your name, city and state, the email addresses confirmed for letters${SIGN_IN_EMAIL_IN_LETTERS ? ' (this includes the address you sign in with)' : ''}, and your Sepia mailbox. A birth year or date only where a site’s form requires it.`,
    why: 'They cannot find and delete your records without it. This is the service.',
  },
  {
    who: 'OpenRouter, and the AI model providers it routes to',
    gets: 'The text of broker replies. The values typed into forms and searches: name, Sepia mailbox, emails confirmed for letters, city, state, country, and a birth year or date for a site that requires one. The text and screenshots of pages the agent opens, which can show other people’s listings.',
    why: 'An AI model reads replies, searches sites, tells namesakes apart and fills forms. These companies handle the data under their own terms. We cannot promise how long they keep it, and we do not yet restrict which model providers are used.',
  },
  {
    who: 'Postmark',
    gets: 'Every email we send, with its content: letters to brokers, and sign-in links, confirmations and invitations to you.',
    why: 'It delivers our email. Open and link tracking are switched off.',
  },
  {
    who: 'Amazon Web Services',
    gets: 'Everything we store (the database, files and backups), incoming email at your Sepia mailbox, and the pages opened in the remote browser.',
    why: 'It hosts the service. Amazon’s mail service keeps its own original of each incoming email for up to 90 days, protected by Amazon’s storage encryption and not by our key.',
  },
  {
    who: 'RevenueCat, with Stripe, Apple or Google taking the payment',
    gets: 'A random account id and your plan. Not your name or email from us. The company you pay gets your payment details from you.',
    why: 'Subscriptions.',
  },
  {
    who: 'Expo, with Apple and Google',
    gets: 'If you turn notifications on: the title and the first part of a “Needs you” card, which can include a listing’s name, age and city.',
    why: 'Phone notifications.',
  },
  {
    who: 'Google',
    gets: 'If you choose “Sign in with Google”: that you signed in to Sepia.',
    why: 'Sign-in.',
  },
  {
    who: 'Our own email provider',
    gets: 'What you write when you email us.',
    why: 'Support.',
  },
]
