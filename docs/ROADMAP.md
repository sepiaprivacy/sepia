# Roadmap

Sepia's goal: **people stop being sold.** Data broker removal is the first tactic, not the whole product. Over time
Sepia makes a person harder to look up with whatever works: legal pressure, removal, quieting the official
channels that spread their data, breaking the links between accounts, and controlled noise. It is data removal
software, not an identity theft protection or monitoring service. Each phase below is a set
of tactics the same agent runs, sold under the same plans.

Why now: AI has made finding someone cheap. Linking anonymous accounts to a real name and home address, cloning a
voice from 30 seconds of video, matching writing style across accounts: all of it used to take a skilled person days
and now takes a few dollars of compute. The old defense, "make it expensive to find me", has to be rebuilt with an
agent on the defending side too.

Last revised 2026-12-22.

## Principles

1. **The agent does the work.** Every tactic runs unattended on a schedule. A person is asked only when the agent
   truly cannot act, and each of those hand-offs is a gap to close, not a feature.
2. **Never send ID.** Demands for identity documents get a written refusal and legal escalation, never a hand-off.
3. **Truthful.** Letters and forms only ever state true facts. Noise (Phase 6) is a separate tactic with its own
   guardrails.
4. **Collect less than we protect.** Keep only what a request needs, encrypt it, delete it when the person leaves.
5. **Proof for everything.** Every letter, reply, form and screenshot is kept and shown to the person.
6. **Honest claims.** The site advertises only what is built and working; numbers come from the data, rounded down.
7. **Open source.** Anyone can read what the agent is allowed to do.

Status labels: **live** (in production), **built** (code and tests exist, not yet proven on real brokers),
**building**, **blocked** (built, but something outside stops it), **next**, **later**, **research**, **parked**.

---

## Where we are today

- **Live:** sepiaprivacy.com, app.sepiaprivacy.com and api.sepiaprivacy.com on one Lightsail server,
  deployed on every push to `main`. The iPhone, Android and web apps are one Expo codebase.
- **Built:** legal letters from a private per-customer mailbox, reply handling, deadlines and escalation, the
  form-filling browser agent (in testing; a site's human check can stop it), households, data export and account
  deletion.
- **Broker data:** 1,009 companies (California, Oregon and Texas registries, reported brokers, EU and UK brokers); 721
  can be written to for a US resident, 844 overall. Platforms (59) and phone companies (13) are kept for account
  deletion and opt-outs.
- **Not proven:** nothing has run against real brokers for a real person yet. That is the next milestone.
- **Blocked:** sign-ups wait on Postmark approving the sending account. Amazon SES declined production access, so
  Postmark sends and SES only receives. Until launch, the site and app collect a waitlist.

## Milestones

| Milestone | What it means | Gate |
| --- | --- | --- |
| **M0. Proven on the owner** | People-search scan and opt-outs, letters and replies run on the owner's real data | Dry run, then live; fix what real sites break |
| **M1. Private beta** | Friends and family, free, fully automated | Postmark approved, M0 done, real-device QA |
| **M2. Paid launch** | Public sign-ups and payments | Company formed, terms and letters reviewed by a lawyer, payments and entitlements, letters domain |
| **M3. Beyond removal** | Exposure audit, quieting official channels, old-account deletion | Phases 2–4 |
| **M4. Harder to look up** | Phone agent, managed accounts, noise | Phases 5–6 |

---

## Phase 1. Get off the market (now → M1)

Make removal work end to end, prove it, launch.

**Letters to data brokers**

| Item | Status | Notes |
| --- | --- | --- |
| Deletion and opt-out letters by email from a private per-customer mailbox | built | 19 US state laws, GDPR, UK, Canada; polite requests in other states |
| Replies read and answered: deleted, needs more info, wants ID (refused), use our form, refused (challenged) | built | |
| Deadlines, reminders, final notices, complaint packets for regulators | built | One packet per regulator; the customer files it. Not yet run against a real broker |
| Yearly renewed request to brokers that confirmed deletion or never answered | built, off by default | `REREQUEST_AFTER_DAYS=365` |
| Replies from a helpdesk or parent-company address: read, held, approved once by the operator for everyone | built | `removals senders`, `removals approve` |
| Broker list merged from the MIT-licensed gary23w/f-ck_data_brokers data | built | 1,009 companies; letters only go to brokers that cover the customer |
| Vermont registry and other states' registries as they appear | next | |
| Parent companies: one request covers every brand a company runs | next | Fewer letters, fewer duplicate replies |
| Filing complaints for the customer (state attorneys general, CalPrivacy, ICO, Canadian commissioners) | parked | Decided: the customer files, from the packet Sepia prepares |
| Broker intelligence: per-broker record of what works (email, form, which model), response times, refusal patterns | building | `broker_stats` exists; feeds routing and the transparency report |

**People-search sites**

| Item | Status | Notes |
| --- | --- | --- |
| Catalog of people-search sites with each one's opt-out steps | built | 47 sites, 43 with a confirmed search page (3 cannot be searched, 1 is gone); widened with facts from the Big-Ass Data Broker Opt-Out List and each site's own pages |
| Find your listing: search, screenshots, deterministic matching | blocked | Every site has an address, but in a test on 2026-12-22 none of the 43 let the server's browser finish a search: bot checks, blocks or paywalls. Amazon's cloud browser (AgentCore), tested the same day, opened 24 of the 43 and returned results on at least 7. Next: letter first, then the cloud browser, then the customer's own browser for sites that refuse the cloud; lean on letters, which already reach the companies behind 33 of the 46 active sites without a search |
| Opt-out, confirmation-email click, evidence | built | |
| Fully automated: search, match, opt-out, confirm, re-scan, all on a schedule | built | Unsure matches are settled with more evidence before asking "Is this you?" |
| People-search sites searched again, and a returned listing removed again | built, in testing | A site is searched again about every three months, and after 30 days where an opt-out was sent, a listing was just removed or one came back. Removal work goes first: [costs.md](costs.md#how-often-a-site-is-searched-again). Next: get more sites to answer |
| Dry run on the owner, then live | next | The M0 gate |
| Wider catalog: 100+ sites, regional and niche directories | later | |

**Hand-offs to remove**

| Item | Status | Notes |
| --- | --- | --- |
| ID demands: refusal and legal escalation, never a hand-off | built | |
| Agentic phone calls and SMS, a number per customer | next | For sites that confirm by phone; steps are saved so they resume, not restart |
| Managed site accounts: generated passwords in an encrypted per-customer vault, the agent signs in | next | For sites that require an account |
| Hand-off rate tracked per site, goal zero | next | |

**Ready for customers**

| Item | Status | Notes |
| --- | --- | --- |
| People on one plan (households): invites, dependents, strict isolation | built | |
| Data export and account deletion | built | |
| Free audit report in the app: found / possibly / not found, with screenshots | built | |
| Sending through Postmark (SES receives replies) | built | Account approval pending |
| Waitlist while sign-ups are closed | live | |
| Every personal field says what it is used for and who receives it | live | |
| Opt-in product emails with one-click unsubscribe | built | On their own stream and domain |
| Real-device QA, then App Store and Play Store builds | next | Web is verified; native isn't |
| Push notifications for things that matter (a broker refused, a listing came back) | next | |
| Payments on web, iOS and Android through RevenueCat | built | Store products and accounts still to create; everyone is free in beta |
| Plan entitlements enforced by the API | built | Applies once billing goes live |
| Separate letters domain (`sepialetters.com`) | next | Protects the main domain's reputation |
| Household gaps: transfer ownership, relationship field for dependents | next | |
| California DROP | parked | See below |

## Phase 2. Know your exposure ("dox yourself first")

See yourself the way an attacker with an AI would. Most of this makes the free audit far more convincing.

| Item | Status | Notes |
| --- | --- | --- |
| Breach check for every known email (Have I Been Pwned) | next | Listed as "coming soon" on the site |
| Search engine results: Google "Results about you" and Bing removal requests | next | The browser agent files these |
| Username sweep across hundreds of sites (Sherlock-style) | next | Shows which old handles still point at you |
| Right-to-know requests: ask the biggest brokers what they hold, and show it | later | Same letters, the access right instead of deletion; powerful proof |
| Reverse image search of your public photos; location leaks in photos you've posted | later | Plus a metadata scrubber in the app |
| Email and domain footprint (theHarvester-style) | later | |
| Exposure score: "what an attacker could find in 10 minutes" | later | The headline of the audit |

## Phase 3. Quiet the official channels

Free, legal opt-outs most people never do, which keep feeding brokers and junk.

| Item | Status | Notes |
| --- | --- | --- |
| Prescreened credit and insurance offers (OptOutPrescreen) | next | The official opt-out run by the credit bureaus |
| National Do Not Call registry | next | |
| Marketing mail (DMAchoice) | later | |
| Phone carrier data-sharing opt-outs (CPNI and marketing) | later | The 13 phone companies in the broker data |
| Credit freezes at the three bureaus | later | Needs SSN, so guided, never stored by Sepia |

## Phase 4. Break the links

Stop separate parts of a life from being joined back together.

| Item | Status | Notes |
| --- | --- | --- |
| Old-account deletion: inventory accounts (breach data, username sweep), the agent closes the unused ones | later | The 59 platforms in the broker data are the start |
| Masked contact points: alias emails per site, alias phone numbers, a mail-forwarding address | later | Builds on the per-customer mailbox and phone numbers |
| Link check: can your anonymous accounts be tied to your real name? | research | Runs privately; the person chooses which accounts |
| Writing-style check and rewrite, so separate personas don't read alike | research | Local model or zero-retention provider only |

## Phase 5. Physical records and people at risk

The paper trail AI can't delete for you, but Sepia can guide and file.

| Item | Status | Notes |
| --- | --- | --- |
| State-by-state guides: property records, voter rolls, court records | later | Guides first, filing help where states allow it |
| People at risk: domestic violence survivors, judges and officials, journalists. Priority handling, Address Confidentiality Program enrollment help, laws like New Jersey's Daniel's Law | later | The people who need this most |
| Mail and deliveries: forwarding service or registered agent; packages to an LLC or trust | later | Partner referrals; no legal advice |
| Asset privacy (LLCs, trusts) through vetted attorneys | research | Referral partnership, likely a premium add-on |
| Travel and biometrics: passport instead of Real ID, opting out of airport face scans | later | Checklists |
| Phone hardening: GrapheneOS, a SIM not in your name, app permission audit | later | Checklists |

## Phase 6. Noise

If staying invisible is impossible, make the real you hard to pick out.

Guardrails, before anything ships:

- **Never point decoys at real people.** A fake address that is someone else's real home can send harassment, or a
  swatting, to an innocent person. Decoy data must be contact points the customer controls (alias emails, forwarding
  addresses, alias numbers) or details that lead nowhere.
- **Never put false statements in legal requests.** Letters stay truthful; noise is separate.
- **Respect platform rules and fraud law.** No fake accounts impersonating anyone, no false information given to
  credit, government, insurance or financial institutions.
- **The customer approves every piece of noise**, and it can be undone.

| Item | Status | Notes |
| --- | --- | --- |
| Family safe word and "verify before you send money" setup | next | Small and cheap; directly addresses voice-clone scams |
| Impersonation monitoring: new accounts using your name, photos or voice | parked | Close to identity protection, which Sepia is not, and which payment companies restrict |
| Seed controlled contact points, so brokers re-collect aliases instead of the real phone, email and address | research | The safest form of "flooding" |
| Decoy profiles that make broker records about the person ambiguous | research | Legal review first |

---

## Platform and operations

| Item | Status | Notes |
| --- | --- | --- |
| Zero-data-retention model providers only for customer data, stated on the security page | built (the page is next) | Every request to OpenRouter says no data collection and zero retention, with an optional provider allow-list (`OPENROUTER_PROVIDERS`). The security page does not name the providers yet |
| Local model option for self-hosters (e.g. Ollama) | built | `MODEL_BASE_URL`: any OpenAI-compatible server, for the agent and the browser service. Tested against a stand-in server only; no particular local model is proven |
| Delete inbound broker mail when an account is deleted, not at the 90-day expiry | built | Amazon's original of each message is deleted as soon as the API has handled it; the bucket keeps unhandled mail 7 days (docs/retention.md) |
| Separate browser workers from the API server as volume grows | later | Browser sessions are the heaviest load |
| Sending reputation: bounce and complaint dashboards, per-domain warm-up, more letter domains if needed | next | |
| Alerts to the operator: failed jobs, model errors, silent mail webhooks, missing backup, full disk | built | `ops-check` every 10 minutes emails `OPERATOR_EMAIL` (docs/deploy.md "When something is wrong") |
| An uptime check from outside the server, a status page | next | The built-in check cannot report that the server itself is down |
| Restore-from-backup drill | built | `backup drill` on the server, `scripts/restore-drill.sh` locally, and in CI. Run it on production before the first paying customer |
| Tests and type check before every deploy | built | `.github/workflows/ci.yml`; protecting `main` is a GitHub setting |
| Key rotation: re-encrypt rows and files under a new `ENCRYPTION_KEY` | next | Without it a leaked key cannot be replaced |
| Collect inbound mail that arrived while the API was down | built | Amazon retries for about an hour; after that the API reads what is left in the inbound bucket itself (`apps/api/src/inbound-copy.ts`). Such mail is unverified unless `INBOUND_TRUST_STORED_VERDICTS=1`, which waits for a check against a real SES object |
| Model cost per customer tracked and capped | built | Spend ledger, caps of $11 in 30 days and $40 in 12 months per person, and $11 and $35 more for each person added to a plan, shared, weekly operator report. |
| Browser time and email in the spend ledger | next | Not in it yet |
| Independent security review before paid launch | later | |
| zod 4 migration | later | |
| A bot GitHub account for automated pushes | later | Keeps personal accounts out of public logs |

## Business

| Item | Status | Notes |
| --- | --- | --- |
| Company: LLC, business bank account and card | next | Before taking money |
| Terms, privacy policy, authorized-agent authorization and letter templates reviewed by a lawyer | next | |
| AWS account on its own billing, leaving the other business's organization | next | |
| Company email on the domain | next | Google Workspace or Zoho |
| Support inbox and help pages | next | |
| Transparency report: which brokers comply, how fast, who refuses | later | From broker intelligence; strong, honest marketing |
| Plans after the beta | later | Free audit, one plan at $69/year and $49/year for each added person to start with, self-hosted free |
| Partnerships: forwarding addresses, attorneys, password managers | later | |

## What we measure

- Time from sign-up to the first confirmed removal.
- Share of found listings removed within 30 and 90 days.
- How often listings come back, and how fast Sepia removes them again.
- Broker response and refusal rates, per broker.
- Hand-offs per customer (goal: zero).
- What the spend ledger shows.

## How this maps to plans (a starting point)

- **Free audit:** Phase 2 reports: people-search listings with screenshots, breaches, search results, exposure score.
- **Sepia Privacy:** Phase 1 removal, plus Phases 3 and 4 as they ship.
- **With people added:** everything above for up to 5 people, plus impersonation monitoring and the family safe word.
- **Add-ons, later:** physical-privacy services through partners, people-at-risk handling, decoys.
- **Self-hosted:** everything the code does, free, with your own mailbox and keys.

New features go into `FEATURES` in `packages/brand/src/plans.ts` with `soon: true` until they ship, so the site, the
app and the pricing table stay in step.

---

## California DROP (parked)

Parked 2026-12-21. Since August 1, 2026, California's Delete Request and Opt-out Platform (privacy.ca.gov/drop) sends
one deletion request to every registered broker. Brokers must check it at least every 45 days, delete within 45 days,
keep deleting new data and report a status per broker; the penalty is $200 per request per day (11 CCR §§ 7601–7622,
Civ. Code § 1798.99.86).

Why parked: only the consumer can start it, by verifying California residency through the state's identity gateway
(Socure or Login.gov), which likely means a license photo, a selfie or an SSN. There is no agent portal or API.
Sepia's own CCPA letters already cover California customers with no ID.

If revisited: an optional "extra push" after setup. The customer files DROP and adds Sepia as their agent; Sepia
stores the 8-digit DROP ID, tracks each broker's status, chases "Pending" past the deadline with a Delete Act letter
and a CalPrivacy complaint, asks which exemption applies on "Exempted", sends a direct letter where DROP says "not
found" but a listing still exists, and covers everything DROP never reaches. Open questions: whether status can be
checked with the DROP ID alone, and whether AB 883 moves brokers to a 30-day cycle from January 1, 2027.
