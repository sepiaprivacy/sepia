// Why people want their data gone: what a listing gives away, and who reads it. The home page's emotional half.
//
// The scenes are written as things that can happen, never as things that happened to a customer. Every fact under one
// is on the linked page, in nearly the same words, and was read there on `readAt`. No victim is named: their stories
// are not ours to sell with. To add a fact, open the source, and link the page itself, not an article about it.

export interface Source { name: string; url: string; readAt: string }

export const SOURCES = {
  /** "Current and past home addresses. Current and past phone numbers. The names ... of your close relatives" and "your new address may have been found through data brokers". */
  nnedv: { name: 'National Network to End Domestic Violence', url: 'https://www.techsafety.org/data-brokers', readAt: '2026-12-28' },
  /** "Epsilon admitted that the DTC Unit sold more than 30 million consumers’ data to fraudulent schemes." */
  doj: { name: 'US Department of Justice, 2021', url: 'https://www.justice.gov/archives/opa/pr/marketing-company-agrees-pay-150-million-facilitating-elder-fraud-schemes', readAt: '2026-12-28' },
  /** "About 1.3% (3.4 million) of all persons age 16 or older were victims of stalking in 2019." */
  bjs: { name: 'Bureau of Justice Statistics', url: 'https://bjs.ojp.gov/library/publications/stalking-victimization-2019', readAt: '2026-12-28' },
  /** Reports are built from other brokers, public social profiles and government records; "your information could re-appear for sale on people search sites". */
  ftcSites: { name: 'Federal Trade Commission', url: 'https://consumer.ftc.gov/articles/what-know-about-people-search-sites-sell-your-information', readAt: '2026-12-28' },
} satisfies Record<string, Source>

/** One made-up listing (the sample person of lib/sample.ts), and what each line of it means to the person in it. */
export const listing = [
  { field: 'Name', value: 'Jordan Kim, 41', means: 'It is you, not someone with your name.' },
  { field: 'Lives at', value: '1421 Alder St, Oakland', means: 'Where you sleep.' },
  { field: 'Phone', value: '(510) 555-0141', means: 'How to reach you at any hour.' },
  { field: 'Relatives', value: 'Dana Kim, Min Kim', means: 'Who to call when you do not answer.' },
  { field: 'Lived at', value: '3 earlier addresses', means: 'Whose door to knock on next.' },
]

/** The four people, in the order the field behind them draws: a house, a phone, a speech bubble, a magnifying glass. */
export const lookers: { t: string; b: string; fact: string; source: Source }[] = [
  {
    t: 'The ex you moved away from.',
    b: 'You changed your number. You told almost nobody where you went. Then a website you never signed up for lists the new address, next to your name.',
    fact: 'About 3.4 million people in the US were stalked in 2019.',
    source: SOURCES.bjs,
  },
  {
    t: 'The voice on your mother’s phone.',
    b: 'He knows her name. He knows yours, and the street you live on. So when he says you have been in an accident and need money now, she believes him.',
    fact: 'One data company admitted selling the details of more than 30 million people to fraud schemes.',
    source: SOURCES.doj,
  },
  {
    t: 'The stranger you made angry.',
    b: 'A comment, a bad review, a hard day at a job that faces the public. It should end when you close the tab. But your name leads to your front door.',
    fact: 'Many of these sites are easy to find and use, even for people who had never heard of them.',
    source: SOURCES.nnedv,
  },
  {
    t: 'Anyone who is a little curious.',
    b: 'A first date. A new coworker. Someone you turned down. They can read your age, your family and your old addresses before you have decided what to tell them.',
    fact: 'These reports are pieced together from other data brokers, public social profiles and government records.',
    source: SOURCES.ftcSites,
  },
]

export const HOTLINE = { number: '1-800-799-7233', href: 'tel:+18007997233' }
