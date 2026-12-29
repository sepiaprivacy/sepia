// What the security page says about stored data and outside companies, as data, so the page and its test read one
// list. Each line was checked against the code named beside it. When the code changes (a column gets encrypted, a
// provider is added), change the line in the same commit. test/honesty.test.ts sorts every text and JSON column of the
// schema under one of these lines (test/stored-columns.ts) and fails on a column or a credential nobody has placed.
import { SIGN_IN_EMAIL_IN_LETTERS } from './audit'
import { FOR_SALE, NO_SALES, WAITLIST, WEB_SEARCH_ENGINES } from './site'

/** Encrypted by the application (AES-256-GCM, packages/db/src/crypto.ts) before it reaches the database or storage. */
export const encrypted: { what: string; where: string }[] = [
  { what: 'Your legal name, city and state', where: 'packages/db/src/store.ts (customers)' },
  { what: 'The email addresses on your profile', where: 'packages/db/src/store.ts (knownEmails)' },
  { what: 'The name you signed your authorization with, the exact text you signed, and the IP address and browser recorded with the signature', where: 'packages/db/src/store.ts (authorization), packages/db/src/account.ts (authorization_records)' },
  { what: 'If you act for someone else: the statement you agreed to, and the IP address recorded with it', where: 'packages/db/src/people-search.ts (dependent_attestations)' },
  { what: 'Optional matching details: birth year or date, other names, past cities, relatives’ names, whether a relative has the same name (and their birth year), phone numbers', where: 'packages/db/src/people-search.ts (hints)' },
  { what: 'The subject and text of every letter and every reply, the from and to addresses of each message, the address a broker asked us to reply to, the mailbox of a broker that bounced, the names of attached files, and the line the agent quoted from a reply', where: 'packages/db/src/store.ts (messages, requests)' },
  { what: 'Confirmation links a broker sent', where: 'packages/db/src/store.ts (requests.links)' },
  { what: '“Needs you” cards and your answers', where: 'packages/db/src/store.ts (tasks)' },
  { what: 'The activity log: each line and the detail kept with it', where: 'packages/db/src/store.ts (events)' },
  { what: 'The subject and text of every update we wrote to you about the work', where: 'packages/db/src/updates.ts (customer_updates)' },
  { what: 'Web-form attempts: the notes, the address the form started and ended on, and the confirmation text read from the page', where: 'packages/db/src/store.ts (form runs)' },
  { what: 'Complaint packets', where: 'packages/db/src/letters.ts (complaints)' },
  { what: 'People-search listings: the details read from a listing, its address, the searches that were run, the record of each search (the name and place searched, the web address reached, what the page said) and of each check whether a listing is gone, and scan and opt-out notes', where: 'packages/db/src/people-search.ts' },
  { what: 'The record behind your search: the facts it works with and the words on a page that showed one, and what was tried and why, in the agent’s own words. Also the web addresses a form or an opt-out went through', where: 'packages/db/src/cases.ts, packages/db/src/store.ts, packages/db/src/people-search.ts' },
  { what: 'Files: our copy of each raw email, and every screenshot', where: 'packages/db/src/store.ts (files.put)' },
  { what: 'Your household’s name, and the address an invitation was sent to', where: 'packages/db/src/households.ts' },
  { what: `${WAITLIST ? 'Your waitlist email address' : 'The address you left to be told when Sepia opens, if you left one'}, and the IP address and browser recorded with your product-updates choice`, where: 'packages/db/src/waitlist.ts, packages/db/src/marketing.ts' },
  { what: 'If you sign in with Google: Google’s sign-in tokens (with the sign-in system’s own key)', where: 'apps/api/src/auth.ts (encryptOAuthTokens)' },
]

/** Stored readable by anyone who can read the database or a backup of it. Disk and bucket encryption still apply. */
export const notEncrypted: { what: string; where: string }[] = [
  { what: 'Your time zone, so an email comes in your morning; which updates were written, when, and which requests they covered. What an update said is encrypted', where: 'packages/db/src/updates.ts, packages/db/src/schema.ts (customers, customer_updates)' },
  { what: 'Your sign-in email address', where: 'packages/db/src/auth-schema.ts (user.email)' },
  { what: 'If you sign in with Google: the name and picture link Google gives us, and your Google account id', where: 'packages/db/src/auth-schema.ts (user, account)' },
  { what: 'For each sign-in session: a device label such as “Chrome on Mac” and the network part of the IP address. Never the full address or the browser’s own string', where: 'apps/api/src/auth.ts (session), apps/api/src/device.ts' },
  { what: 'Your Sepia mailbox address. It is random and holds nothing of your name', where: 'apps/api/src/onboarding.ts' },
  { what: 'Where you live as a country and a law (for example “California”), which brokers were written to, request statuses and dates, what kind of answer each reply was, your plan and whether a code gave it, household roles, notification tokens and your notification choices', where: 'packages/db/src/schema.ts' },
  { what: 'For each web-form attempt: its outcome, a short reason code and which kinds of detail were filled in or missing. Never the values', where: 'packages/db/src/store.ts (form runs)' },
  { what: 'Complaint packets: which regulator, which requests and whether you filed it. The packet itself is encrypted', where: 'packages/db/src/letters.ts (complaints)' },
  { what: 'Which people-search sites were searched, which of them showed a listing and its status. What the listing says is encrypted', where: 'packages/db/src/schema.ts (people_search tables)' },
  { what: 'For the record behind your search: which site a step was about, what kind of step and what kind of fact (a city, a relative), and fixed words for why and how it ended. Never the values', where: 'packages/db/src/schema.ts (case tables)' },
  { what: 'How far you have read What’s new, and which suggestions you put away: the kind of question and an id. Never a name or a place', where: 'packages/db/src/signed-in.ts (news_reads, ask_dismissals)' },
  { what: 'What the AI work for your account cost: amounts, times, the model, and which request or site it was for', where: 'packages/db/src/spend.ts' },
  { what: 'When each address on your profile was confirmed and whether letters list it, when you signed or withdrew your authorization and which version, your product-updates choice with the wording you saw, and which product emails were sent to you', where: 'packages/db/src/schema.ts (customers, authorization_records, marketing tables)' },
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
    why: 'An AI model reads replies, searches sites, tells namesakes apart and fills forms. Every request asks OpenRouter to use only providers that do not collect prompts for training and that keep no copy of them; when none qualifies the request fails and nothing is sent elsewhere. These companies still handle the data under their own terms, and we cannot promise how long they keep it.',
  },
  {
    who: 'Postmark',
    gets: 'Every email we send, with its content: letters to brokers, and sign-in links, confirmations, invitations and notices to you.',
    why: 'It delivers our email. Open and link tracking are switched off.',
  },
  {
    who: 'Amazon Web Services',
    gets: 'Everything we store (the database, files and backups), incoming email at your Sepia mailbox, and the pages opened in the remote browser.',
    why: 'It hosts the service. Amazon’s mail service holds its own original of each incoming email, protected by Amazon’s storage encryption and not by our key, until we have stored our encrypted copy; then we delete it. One we could not handle is deleted by Amazon after 7 days.',
  },
  {
    who: 'RevenueCat, with Stripe, Apple or Google taking the payment',
    gets: `${NO_SALES ? 'Nothing yet, because plans cannot be bought. Once they can: a' : 'A'} random account id and your plan. Not your name or email from us. The company you pay gets your payment details from you.`,
    why: 'Subscriptions.',
  },
  ...(FOR_SALE
    ? [
        {
          who: 'Link, a Stripe company, if you buy a plan on our website',
          gets: 'Your name, email address, billing address and payment details, from you at checkout, and which plan you bought. We and RevenueCat can see all of it in our Stripe account except your full card number.',
          why: 'It sells the plan, charges your card and files the sales tax. It handles the data under its own privacy policy.',
        },
      ]
    : []),
  {
    who: 'Expo, with Apple and Google',
    gets: 'If you turn notifications on: your phone’s notification token and one fixed line of text saying that something needs you. Never what the card says.',
    why: 'Phone notifications.',
  },
  ...(WEB_SEARCH_ENGINES.length
    ? [
        {
          who: `Search engines: ${WEB_SEARCH_ENGINES.join(' and ')}`,
          gets: 'The words of a search: your name, or another name you have used, and, where it helps, your cities, your age and the names of relatives you gave us. Not that the search is for you, and never a phone number or an email address.',
          why: 'They show pages about you on sites that do not let our browser look. We search there for people whose data we remove. You can turn it off at any time in the app, under Information.',
        },
      ]
    : []),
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
