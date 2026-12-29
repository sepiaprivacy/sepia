// Home page FAQ. Plain text answers so they can also go into FAQPage JSON-LD.
//
// Every answer describes what the code does today. Numbers come from the data (lib/audit.ts, lib/registry.ts). Nothing
// here states what a law requires as a fact: until counsel signs the law table (lib/legal.ts COUNSEL_REVIEWED) the
// answers say what the letters ask for and that the citations are unreviewed.
import { LAWS, NOTICE_GRACE_DAYS, REMINDER_GRACE_DAYS } from '@sepia/core'
import { ANYBODY, LIMITS, optOutsSoon, packetSoon, PRICE_LINE } from '@sepia/brand'
import { audit, AUDIT_MAY_USE_AI, LETTERS_PER_DAY, LISTING_SHOTS, SIGN_IN_EMAIL_IN_LETTERS, weeksToWriteAll } from './audit'
import { COUNSEL_REVIEWED } from './legal'
import { coverage } from './registry'
import { BY_CODE, LETTERS_HELD, LETTERS_HELD_LINE } from './site'

const laws = Object.values(LAWS).filter((l) => l.binding)
const usStates = laws.filter((l) => l.region === 'US').length
const review = COUNSEL_REVIEWED ? '' : ' A lawyer has not reviewed those citations yet.'
const packet = packetSoon()
  ? 'A prepared complaint packet is coming soon.'
  : 'Sepia prepares the packet for you: the dated letters, the delivery records, the replies and the regulator’s filing link.'

export const faq = [
  {
    q: 'Isn’t my information already out there anyway?',
    a: 'Some of it is, in places like court and property records, and no service can take it out of those. What people-search sites do is gather it on one page that anyone can open in seconds. When that page is gone, a person who wants to find you has to know where to look, and put in more time or money. That is what removal is for: it makes you harder to find, not invisible.',
  },
  {
    q: 'Is this legal?',
    a: `Asking a company to delete your data is legal everywhere. What the company must do depends on where you live. For ${usStates} US states, the EU, the UK and Canada, Sepia’s letters name the privacy law it relies on.${review} Everywhere else in the US the letter is a polite request, and a broker may decline it. Sepia sends each request in your name, with your signed permission. Sepia is not a law firm and this is not legal advice.`,
  },
  {
    q: 'What is an authorized agent?',
    a: 'Someone you allow to send privacy requests for you. Before any letter goes out you sign a one-page authorization that lets Sepia send deletion and opt-out requests in your name and handle the replies. The letters themselves are written in your name. A broker may ask you to confirm a request directly. Sepia never sends an identity document for you. You can withdraw the authorization at any time in Settings: that stops all new work at once and is recorded. Pausing the agent stops sending without withdrawing it.',
  },
  {
    q: 'Why not just do it myself?',
    a: `You can, and the free self-hosted version gives you the same tools. Done by hand it means ${coverage.label} companies, each with its own email address or web form, a deadline to track where a law sets one, and replies that ask for your driver’s license or say “we could not find you”. Sepia sends the letters, reads the replies and keeps the record.`,
  },
  {
    q: 'Will brokers see my real email address?',
    a: `Yes, the ones on your profile that are confirmed for letters.${SIGN_IN_EMAIL_IN_LETTERS ? ' This includes the address you sign in with: it is added and confirmed when you sign in, and today it cannot be left out.' : ' The address you sign in with is not one of them unless you add it, and you can take any address off the list.'} Brokers match records by email, so each letter lists those addresses next to your name and city. You see a letter with your own details before anything is sent. What Sepia keeps away from brokers is the conversation: letters go out from a private Sepia mailbox, they ask the broker to reply there, and they tell the broker not to add that mailbox to any record. Sepia never connects to your own inbox.`,
  },
  {
    q: 'Will you ask for my ID or Social Security number?',
    a: `No. Sepia does not collect either and the agent will not send one. When a broker asks for an ID, Sepia answers with a fixed letter that refuses and asks the broker to verify you against what it already holds. Your birth date is different: it is optional. It helps tell you apart from people with your name, and it goes to a people-search site only when that site’s search or opt-out form calls for it, at the precision the site needs (the year alone when the year will do). The AI model that fills that form sees it too.${optOutsSoon() ? ' The hosted service does not send those opt-outs yet.' : ''}`,
  },
  {
    q: 'Can one plan cover more than me?',
    a: `Yes. ${PRICE_LINE} ${ANYBODY} Each person has their own profile, letters and private mailbox. Every adult signs their own authorization. A parent or guardian signs for a child.`,
  },
  {
    q: 'How long does it take?',
    a: `You approve the first letter, and then up to ${LETTERS_PER_DAY} go out a day. At that pace the first letters to the ${coverage.emailLabel} companies that take email need about ${weeksToWriteAll} weeks or more.${LETTERS_HELD ? ` ${LETTERS_HELD_LINE}` : ''} Where a privacy law applies, the letter states the deadline, usually 45 days in the US. If the broker stays quiet, Sepia sends a reminder the day after the deadline and a final notice ${REMINDER_GRACE_DAYS} days later. If that is ignored too, ${NOTICE_GRACE_DAYS} days later the request goes into a complaint packet. You file complaints yourself; Sepia never files one in your name. ${packet}`,
  },
  {
    q: 'What does the free audit check?',
    a: `It starts as soon as you give your name and where you live, before you sign anything. It searches ${audit.count} people-search sites with plain code: ${audit.list}. A site that asks for a human check, wants something first, refuses or cannot be read is shown as such. You get a screenshot of up to ${LISTING_SHOTS} listings per site that may be you.${AUDIT_MAY_USE_AI ? ' If a listing is unclear, an AI model may open it to tell people with your name apart.' : ' No AI model is used for the free audit.'} Your report also names the other ${audit.notScanned} sites in Sepia’s catalog and says they were not scanned. A clean result does not prove you are not listed anywhere.`,
  },
  ...(BY_CODE
    ? [
        {
          q: 'How do I get removal today?',
          a: 'With an access code. Plans cannot be bought yet, so for now we give codes to a limited number of people. A code turns on a plan, free, for a set time. It does not renew, and nothing is charged. The free audit is open to everyone.',
        },
      ]
    : []),
  {
    q: 'What can’t Sepia do yet?',
    // The same list the pricing page, the walkthrough and the app print (a test holds every surface to it).
    a: `${LIMITS.join(' ')} Web forms are built and in testing, so they may fail on a site. The pricing page lists every feature and marks what is in testing or coming soon.`,
  },
  {
    q: 'Can I see what the agent is doing?',
    a: 'Yes. Every letter, every reply, every form it tried (with a screenshot) and every step is in your dashboard, in order. You can pause the agent, download your data, or delete your account.',
  },
]
