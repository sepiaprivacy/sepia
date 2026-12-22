// Home page FAQ. Plain text answers so they can also go into FAQPage JSON-LD. Legal statements here need counsel review.
import { PACE } from '@sepia/brand'
import { LAWS } from '@sepia/core'
import { coverage } from './registry'

const states = Object.values(LAWS).filter((l) => l.region === 'US' && l.binding).length

export const faq = [
  {
    q: 'Is this legal?',
    a: `Yes. California and ${states - 1} other US states give you the right to ask a business to delete the personal information it holds about you, and to stop selling it. So do the GDPR in Europe and the UK, and PIPEDA in Canada. These laws also let you name an authorized agent to make the request for you. Sepia Privacy sends the request in your name, with your signed permission, and cites the law that applies where you live.`,
  },
  {
    q: 'What is an authorized agent?',
    a: 'Someone you formally allow to exercise your privacy rights for you. When you start a paid plan you sign a one-page authorization that lets Sepia Privacy send deletion and opt-out requests on your behalf. Brokers may ask to see it; they may not use it as an excuse to demand your ID. You can revoke it at any time, and the agent stops.',
  },
  {
    q: 'Why not just do it myself?',
    a: `You can, and the free self-hosted version gives you the same tools. Done by hand it means ${coverage.label} data brokers, each with its own email or web form, a 45-day clock on every one, replies that ask for your driver’s license or say “we could not find you”, and re-checking every few months because listings come back. Sepia does that work every day and keeps the receipts.`,
  },
  {
    q: 'Will brokers email my real inbox?',
    a: 'No. Sepia gives you a private mailbox that exists only for this. Letters go out from it and brokers reply to it, so your own inbox never gets the replies, and no broker gets your everyday address, one more thing to sell, from us. You see every message in the app.',
  },
  {
    q: 'Will you ask for my ID or Social Security number?',
    a: 'Never. We don’t collect it and the agent will not send it. When a broker asks for an ID, Sepia answers with a letter explaining that the broker can verify you against the information it already holds, and that an opt-out of sale needs no verification at all in California. Your birth date is different: it’s optional, and Sepia only sends it to a people-search site that won’t remove you without it, and only as much as that site needs (the year alone when the year will do).',
  },
  {
    q: 'What about my family?',
    a: 'Sepia Family covers up to four people in one household, each with their own profile, letters and private mailbox. Every adult signs their own authorization. You see the whole household’s progress in one place.',
  },
  {
    q: 'How long does it take?',
    a: `Letters start going out the day you approve them: ${PACE.yearly.lettersPerDay} a day on a yearly plan, ${PACE.monthly.lettersPerDay} a day on a monthly plan. Most brokers answer within their legal deadline, usually 45 days in the US. Some confirm in days; the stubborn ones get a reminder, a final notice, and then a complaint packet you can file with the regulator. People-search listings are re-scanned every month and re-removed if they come back.`,
  },
  {
    q: 'Can I see what the agent is doing?',
    a: 'All of it. Every letter, every reply, every form it filled (with a screenshot) and every decision is in your dashboard, in order. You can pause the agent, export everything, or delete your account and all of its data.',
  },
]
