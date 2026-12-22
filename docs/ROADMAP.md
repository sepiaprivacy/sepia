# Roadmap

Sepia's goal: **people stop being sold.** Data broker removal is the first tactic, not the whole product. Over time
Sepia should protect a person's identity online with whatever works: legal pressure, removal, breaking the links
between accounts, and controlled noise. Each phase below is a set of tactics the same agent can run, sold under the
same plans.

Why now: AI has made finding someone cheap. Linking anonymous accounts to a real name and home address, cloning a
voice from 30 seconds of video, matching writing style across accounts: all of it used to take a skilled person days
and now takes a few dollars of compute. The old defense, "make it expensive to find me", has to be rebuilt with an
agent on the defending side too.

Status labels: **live**, **building**, **next**, **later**, **research**.

---

## Phase 1. Get off the market (now)

The current product. Make removal work end to end, prove it on real people, then launch.

"Built" means the code exists and passes tests with mocks and test pages. "Proven" means it has worked against real
brokers for a real person. Nothing is proven yet; that is the job of this phase.

**1a. Removal works end to end**

| Item | Status | Notes |
| --- | --- | --- |
| Legal deletion letters by email, from a private per-customer mailbox | built | 19 US state laws, GDPR, UK, Canada; polite requests in other states |
| Broker replies read and answered; deadlines, reminders, final notices, complaint packets | built | Classification tested live on a cheap model |
| Browser agent fills a broker's web form, CAPTCHAs included | built | Tested on test forms and a test CAPTCHA, not on real broker sites |
| Broker list: 603 from the California registry | built | National companies; letters go to them wherever the customer lives |
| Broker list: about 1,300 companies, merging the MIT-licensed gary23w/f-ck_data_brokers data (Oregon and Texas registries, reported brokers, EU and UK brokers) | building | Platforms and phone companies are kept apart for a later "delete old accounts" feature |
| People-search catalog: the top ~30 sites, with each one's opt-out steps | building | Written from each site's own pages |
| Find-your-listing search, screenshots and matching | building | Most people-search opt-outs need the URL of your listing |
| Free audit: scan of people-search sites with screenshots | building | Advertised on the site; not built until this lands |
| People-search opt-out, confirmation-email click, evidence | building | Each listing approved by the customer at first |
| Monthly re-scan and re-removal | building | |
| Dry run on the owner: search and screenshot only, then opt-outs one at a time | next | Shows where sites block automation before customers rely on it |
| Fully automated by default: search, match, opt-out, confirmation, re-scan, all on a schedule | building | The person is asked only when the agent truly can't act; dry run and approve modes are for testing |
| Agentic phone calls and SMS with a number per customer | next | For sites that confirm by phone; same approach as the voice agent built for another product. Removes that hand-off |
| Managed site accounts: generated passwords in an encrypted per-customer vault, agent signs in | next | For sites that require an account to opt out. Removes that hand-off |
| ID demands answered with a refusal and legal escalation, never handed to the person | built | Letters already do this; people-search uses the same path |

**1b. Ready for customers**

| Item | Status | Notes |
| --- | --- | --- |
| Households (Sepia Family): invites, dependents, strict isolation | built | |
| Data export and account deletion | built | |
| Web and app on the live server, deploy on every push | live | sepiaprivacy.com, app., api. |
| SES production access | building | Case open with AWS; sign-ups wait on it |
| Waitlist while sign-ups are closed | next | Replace the sign-in link that never arrives |
| Payments: Stripe on web, RevenueCat on iOS/Android | next | The seam exists in `apps/app/src/billing`; beta is free today |
| Plan entitlements enforced by the API | next | Today the plan is recorded, not enforced |
| Separate letters domain (`sepialetters.com`) | next | Waiting on registration; protects the main domain's reputation |
| California DROP | parked | Its identity check (likely a license photo or SSN through the state's vendors) is too much friction to build around now. Notes kept below |
| Real-device QA on iPhone and Android | next | Web is verified; native isn't |
| Company: LLC, business bank account, terms, privacy policy, authorized-agent authorization reviewed by a lawyer | next | Needed before taking money |
| Move the AWS account to its own billing | next | Separate from the other business; ~7 days after creation |

### California DROP (parked)

Parked 2026-12-21: the customer must verify their identity with the state themselves (California Identity Gateway,
using Socure or Login.gov), which likely means a license photo, a selfie or an SSN. Sepia's own CCPA letters already
cover California customers without any ID. Revisit once someone has walked through DROP and we know the real friction.

Since August 1, 2026, California's Delete Request and Opt-out Platform (privacy.ca.gov/drop) sends one deletion
request to every registered broker. Brokers must check it at least every 45 days, delete within 45 days, keep
deleting new data, and report a status per broker; the penalty is $200 per request per day. Researched 2026-12-21
from the adopted regulations (11 CCR §§ 7601–7622) and Civ. Code § 1798.99.86.

What it means for Sepia:

- **The customer has to start it.** Only the consumer can verify California residency (through the state's identity
  gateway); an authorized agent can help only after that. There is no agent portal, API or bulk filing. The consumer
  then adds the agent (name, email, trade name) to their DROP request.
- **Sepia's flow for California customers:**
  1. Onboarding offers a guided DROP step: what to have ready, a link to DROP, and Sepia's agent details to paste in.
     Required identifiers are name, date of birth and ZIP code; we suggest adding the emails and phone numbers Sepia
     already knows.
  2. The customer gives Sepia their 8-digit DROP ID, stored encrypted like other personal fields.
  3. Sepia tracks the per-broker status DROP reports (Deleted, Opted out, Exempted, Record not found, Pending). Status
     can take up to 90 days to appear.
  4. Sepia acts on what DROP leaves open:
     - **Pending past the deadline:** a follow-up letter citing the Delete Act, then a complaint to CalPrivacy.
     - **Exempted:** ask which exemption applies.
     - **Record not found, but Sepia's own search still finds a listing:** a direct CCPA letter with the details DROP
       can't carry (DROP takes ZIP code, not the street address).
     - **Deleted:** re-check the listing later; brokers must keep deleting new data.
  5. Everything DROP never reaches gets Sepia's normal letters and forms: people-search sites and brokers that
     aren't registered, data DROP exempts, and first-party data.
- **The pitch in California:** "DROP is free and you should use it. Sepia sets it up with you, checks the brokers
  actually complied, chases the ones that didn't, and covers the sites DROP can't reach."
- **Open questions:** whether an agent can check status with the DROP ID alone or needs the consumer's sign-in each
  time, and whether AB 883 moves brokers to a 30-day cycle from January 1, 2027.

## Phase 2. Know your exposure ("dox yourself first")

See yourself the way an attacker with an AI would. Most of this fits the free audit and makes it far more convincing.

| Item | Status | Notes |
| --- | --- | --- |
| Breach check for every known email (Have I Been Pwned) | next | Already listed as "coming soon" on the site |
| Username sweep across hundreds of sites (Sherlock-style) | next | Shows which old handles still point at you |
| Email and domain footprint (theHarvester-style) | later | |
| Reverse image search of your public photos; EXIF/location leaks in photos you've posted | later | Plus a one-tap metadata scrubber in the app for photos before you share them |
| Search engine results: Google "Results about you" removal requests, Bing equivalents | next | The browser agent can file these |
| Paid aggregator check (TruthFinder/Whitepages-style) to see what a $20 search returns | research | Cost and terms of use to check |
| Exposure score with a plain "what an attacker could find in 10 minutes" report | later | The headline of the audit |

## Phase 3. Break the links

Stop separate parts of a life from being joined back together.

| Item | Status | Notes |
| --- | --- | --- |
| Old-account deletion: inventory accounts (from breach data and username sweep), then the browser agent closes the ones you don't use | later | Fewer accounts, fewer breaches, fewer links |
| Masked contact points: alias emails per site, alias phone numbers, mail-forwarding address | later | Sepia already runs per-customer mailboxes; extend to everyday aliases. Partner for phone numbers and mail forwarding rather than building them |
| Link check: can your anonymous accounts be tied to your real name? | research | Run privately; the person chooses which accounts to include |
| Writing-style check and rewrite, so separate personas don't read like the same person | research | Must run privately; a local model or zero-retention provider only |

## Phase 4. Physical and public records

The paper trail AI can't delete for you, but Sepia can guide and file.

| Item | Status | Notes |
| --- | --- | --- |
| State-by-state guides: property records, voter rolls, court records, and each state's Address Confidentiality Program for people at risk | later | Guides first, filing help where states allow it |
| Mail and deliveries: forwarding service or registered agent; packages addressed to an LLC or trust | later | Partner referrals; no legal advice |
| Asset privacy (LLCs, trusts) through vetted attorneys | research | Referral partnership, likely a premium add-on |
| Travel and biometrics: passport instead of Real ID, how to opt out of airport face scans | later | Short checklists in the app |
| Phone hardening: GrapheneOS, a SIM not tied to your name, app permission audit | later | Checklists |

## Phase 5. Noise (active obfuscation)

Where the product goes long-term: if staying invisible is impossible, make the real you hard to pick out.

Guardrails, before anything ships:

- **Never point decoys at real people.** A fake address that is someone else's real home can send harassment, or a
  swatting, to an innocent person. Decoy data must be contact points the customer controls (alias emails, forwarding
  addresses, alias numbers) or details that lead nowhere.
- **Never put false statements in legal requests.** Deletion letters stay truthful; noise is a separate tactic.
- **Respect platform rules and fraud law.** No fake accounts impersonating anyone, no false information given to
  credit, government, insurance or financial institutions.
- **The customer approves every piece of noise**, and it can be undone.

| Item | Status | Notes |
| --- | --- | --- |
| Seed controlled contact points: when brokers re-collect, they collect aliases, not the real phone, email and address | research | The safest form of "flooding": noise that is useful to the customer and harmless to everyone else |
| Decoy profiles that make broker records about the person ambiguous | research | Legal review first |
| Monitor for impersonation: new accounts using your name, photos or voice | later | Fits the Family plan (deepfake scams target relatives) |
| Family safe word and "verify before you send money" setup | next | Small, cheap, directly addresses voice-clone scams |

## Throughout: practice what we preach

Sepia asks people to trust it with exactly the data it promises to protect. It should hold itself to the same standard.

- **Model providers:** route customer data only to OpenRouter providers with zero data retention, and say so on the
  security page. Offer a local model for self-hosters (e.g. Ollama with an open-weight model).
- **Collect less:** never collect ID documents (already true), keep only what a letter needs, encrypt what we keep
  (already true), and delete inbound broker mail when an account is deleted rather than at the 90-day expiry.
- **Open source** stays the proof: anyone can read what the agent is allowed to do.
- **Claims:** the site only advertises what is built and working. Coverage numbers come from the merged broker data,
  rounded down; anything not shipped is marked "coming soon".

## How this maps to plans (a starting point)

- **Free audit:** Phase 2 reports (breaches, username sweep, search results, exposure score).
- **Sepia Privacy:** Phase 1 removal, plus Phase 3 account deletion and masked contacts as they ship.
- **Sepia Family:** everything above for up to 4 people, plus impersonation monitoring and the family safe word.
- **Add-ons, later:** physical-privacy services through partners (forwarding addresses, attorneys), decoys.

New features go into `FEATURES` in `packages/brand/src/plans.ts` with `soon: true` until they ship, so the site, the
app and the pricing table stay in step.
