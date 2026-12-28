# Pricing

> **A starting price.** On sale on the web since 2026-12-28. The phone apps are not out yet.

## The plans

**One plan, sold by the year. You add people to it.**

| Plan | Price | Who it's for |
|---|---|---|
| **Free audit** | $0, no card | A search of the people-search sites Sepia can search with plain code, with screenshots |
| **Sepia Privacy** | **$69/year** billed yearly, and $49/year for each person added | Letters to the brokers on Sepia's list and follow-up, for 1 to 10 people |
| **Self-hosted** | Free, open source | The whole product on your own machine, with your own mailbox and OpenRouter key |

| People covered | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| Price a year | **$69** | **$118** | **$167** | **$216** | **$265** | **$314** | **$363** | **$412** | **$461** | **$510** |

- $69 for the first person and $49 for each person added, up to 10 people in total.
- Nobody is ever charged per removal.
- The same price at each renewal, for the same number of people. Yearly only.
- The free audit and the self-hosted version stay free.

### Adding and taking off people

- Anybody can be added: partners, parents, housemates, friends, wherever they live. In the app the group is called a household; that is
  only its name.
- People you add are covered at once. Covering fewer people starts at the next renewal.
- If more people are set up than the plan covers, the owner has a place first, then the others in the order they were added. Nobody
  is removed and nothing is deleted.
- Each adult has their own login and signs their own authorization.
- A plan covers its people plus one replacement in any 12 months. Somebody who moves up into a free place on a smaller plan is that
  replacement.
- **Access codes, plans and households made for "family" keep working and still cover 4 people.** A code made for one person still covers
  one.

How the plan is sold and enforced: [billing.md](billing.md). While `BILLING_MODE=beta` every account has the plan for free, and letters to
brokers are included.

## Where the numbers live

The prices, the limits on AI work and how removal goes first are in one file, `packages/core/src/plan.ts`. `packages/brand/src/plans.ts` holds
what the plan includes and feeds the site, the app's `/pricing` page and the plan step of onboarding. `apps/site/test/honesty.test.ts` holds
the feature table and the limits on this page to it, and `apps/site/test/plan-numbers.test.ts` the prices here and in
[billing.md](billing.md).

The rule for every row and every sentence about the product: it says what the code does today. Something not built
is marked `soon`. Something built but not yet proven on real sites says "in testing". Numbers that come from data
(how many brokers, how many people-search sites the audit searches) are computed at build time, never typed into copy.

## What the plan includes

✓ included, — not included, a word in a cell is a note. *(soon)* is not built yet. The people-search opt-out rows
are built and in testing: on the hosted service the default `PEOPLE_SEARCH_MODE` is `approve`, so you confirm a
listing is you and Sepia then submits the opt-out.

| Feature | Free | Sepia | Self-hosted |
|---|---|---|---|
| Audit of the people-search sites Sepia can search with plain code | ✓ | ✓ | ✓ |
| A screenshot of up to 3 listings per site that may be you | ✓ | ✓ | ✓ |
| Every site named in your report, including the ones not scanned | ✓ | ✓ | ✓ |
| Search of the other people-search sites in the catalog | — | in testing | in testing |
| Data breach check for your emails *(soon)* | ✓ | ✓ | ✓ |
| A deletion letter to every broker on Sepia’s list that takes email | — | ✓ | ✓ |
| Reads replies and answers ID demands, “can’t find you” and refusals | — | ✓ | ✓ |
| Never asks for an ID document, and never sends one | ✓ | ✓ | ✓ |
| A private Sepia mailbox for broker replies | — | ✓ | your own mailbox |
| Web forms for brokers that take no email | — | in testing | in testing |
| People-search opt-outs, after you confirm a listing is you | — | in testing | in testing |
| Deadlines tracked, with a reminder and a final notice, where a privacy law sets one | — | ✓ | ✓ |
| People-search sites searched again about every three months, sooner after a removal or a return | — | in testing | in testing |
| A listing that comes back after an opt-out is opened again | — | in testing | in testing |
| Complaint packet for the regulator, ready for you to file | — | ✓ | ✓ |
| Every letter and reply in your dashboard | — | ✓ | ✓ |
| A log of what your agent did | — | ✓ | ✓ |
| Pause, data export and account deletion | ✓ | ✓ | ✓ |
| Web app | ✓ | ✓ | ✓ |
| iPhone and Android apps *(soon)* | ✓ | ✓ | — |
| People covered | 1 | 1 to 10 | 1 per install |

## Repeat removals

**The customer is charged nothing extra.** They buy a year of work, not a number of removals. A listing that comes back in the second month and one
that comes back in the twentieth are handled the same way, as long as the plan runs. All of it counts against the limit on AI work, and removing
goes before searching. Work past the limit waits. It is never billed.

**What it does not cover today,** and what no page may promise:

- **Brokers are asked once,** with a reminder and, where a law sets a deadline, a final notice. Only people-search listings are removed again. A
  yearly renewed request to brokers that deleted the person or never answered is built and switched off (`REREQUEST_AFTER_DAYS`).
- **A return is seen when that site's turn comes.** That is about every three months, and 30 days after a removal. Some sites turn the search away.
- **A listing at a new address needs a new answer.** The customer is asked "Is this you?" again. Only the same person at the same
  listing address is opened again without asking.

## What Sepia cannot do yet

The same list, word for word, is printed on the site's pricing page, its walkthrough and its FAQ, and on the app's
pricing page (`LIMITS` in `plans.ts`; the honesty test holds this copy and those pages to it):

- It cannot promise that a broker deletes you. Brokers can refuse, ignore a letter or collect your data again.
- It cannot promise to get through a site’s human check (CAPTCHA). When a check stops a form, the attempt is recorded and tried again later.
- It does not file regulator complaints. You file them yourself.
- It does not ask a broker again once that broker has answered. Only people-search sites are searched again: about every three months, sooner where a listing was just removed or came back, and some sites turn every search away. Removal goes first, so searching again waits while replies, web forms and opt-outs need the AI limit, or once scans have used their part of it. Until there is room, only the few sites plain code can read are searched.
- It works within a limit on AI use per person. The people on one plan also share a limit, which grows with each person added, so there can be less AI work for each of them than on a plan for one. At a limit, reading replies, web forms and scans wait until there is room. Letters and deadlines continue, and your activity log says so.
- It cannot finish an opt-out that needs a phone call, a text message or an account on the site.
- There are no iPhone or Android apps yet. The web app works in a phone browser.

How the limit on AI work is counted, shared and set: [spend-limits.md](spend-limits.md).

## How it compares

US dollars, a year, before tax. **Every price was read on the vendor's own page on 2026-12-25.** A star marks our own arithmetic from the vendor's price for
one person: the vendor does not say that this is how it sells to several people. "Unknown" means that we did not find it, not that it does not exist.

| Service | 1 person | 2 people | 4 people | Vendor's page |
|---|---|---|---|---|
| jdelete, one scan and not a year | $12 | $24* | $36 for 4 scans | [pricing](https://jdelete.com/pricing) |
| EasyOptOuts | $19.99 | $39.98* | $79.96* | [pricing](https://easyoptouts.com/pricing) |
| Optery Core | $39 | $54.60 to $78* | $109.20 to $156* | [pricing](https://www.optery.com/pricing/), [family: up to 30% off](https://www.optery.com/family/) |
| **Sepia Privacy** | **$69** | **$118** | **$216** | this page |
| PrivacyHawk Premium | $74.99 | $199.99, for up to 4 | $199.99 | [pricing](https://privacyhawk.com/pricing) |
| Incogni Standard | $95.88 | $191.76* | $191.88, for up to 5 | [pricing](https://incogni.com/pricing) |
| Incogni, first year with its own public code | about $43* | about $86* | about $86*, for up to 5 | [code](https://blog.incogni.com/incogni-discount-code/), not tried |
| Privacy Bee Essentials | about $96 | unknown, a small discount | unknown, a small discount | [pricing](https://privacybee.com/pricing/) |
| Malwarebytes Personal Data Remover | $99.99 | unknown | unknown | [product](https://www.malwarebytes.com/personal-data-remover) |
| Norton Privacy Monitor Assistant | $109.99 | unknown | unknown | [product](https://us.norton.com/products/privacy-monitor-assistant) |
| Cloaked | $119.99 | $174.99 | $299.99 | [pricing](https://www.cloaked.com/pricing) |
| DeleteMe | $129 | $229 | $329 | [plans](https://joindeleteme.com/privacy-protection-plans/), read from the page's code |
| Aura, a bundle with much more in it | $144 | $264 | $384, for 5 adults | [pricing](https://www.aura.com/pricing) |
| Kanary Core | $250 | $375* | $625* | [pricing](https://www.kanary.com/pricing), added members half price |

| Service | Is a return removed again at no charge? | Refund | Price at renewal | Vendor's page |
|---|---|---|---|---|
| jdelete | No. It does not watch for returns, and a new scan is bought. (A request nobody answered is sent once more after 45 days) | 14 days | none, it does not renew | [FAQ](https://jdelete.com/faq), [terms](https://jdelete.com/terms) |
| EasyOptOuts | Yes, 3 rounds a year | 150 days | unknown | [terms](https://easyoptouts.com/terms) |
| Optery | Yes, every 30 days † | 30 days | unknown | [pricing](https://www.optery.com/pricing/) |
| **Sepia Privacy** | **People-search listings: yes, within the AI limit, in testing. Brokers: asked once today** | **14 days on the web** | **the same, said before the purchase** | this page |
| PrivacyHawk | Yes, 12 rounds a year | unknown | unknown | [pricing](https://privacyhawk.com/pricing) |
| Incogni | Yes, [every 60 or 90 days](https://blog.incogni.com/deloitte-independent-limited-assurance-report/) | 30 days, not after a renewal | can change with notice | [terms](https://incogni.com/legal/terms-of-service) |
| Privacy Bee | Described as continuous, not confirmed | 30 days, not on its top plan | unknown | [pricing](https://privacybee.com/pricing/) |
| Malwarebytes | Described as ongoing | 60 days | unknown | [product](https://www.malwarebytes.com/personal-data-remover) |
| Norton | Yes, every 90 days | 60 days | "may be higher than the initial price" | [product](https://us.norton.com/products/privacy-monitor-assistant) |
| Cloaked | Yes | none stated | unknown | [pricing](https://www.cloaked.com/pricing) |
| DeleteMe | Yes, every 3 months † | in full before the first report, then in part | not said in its terms | [terms](https://joindeleteme.com/permission-slip/terms-of-service/) |
| Aura | Yes | 60 days | unknown | [removal](https://www.aura.com/data-removal-service), [pricing](https://www.aura.com/pricing) |
| Kanary | Yes, 12 rounds a year | 30 days, the first month only | unknown | [pricing](https://www.kanary.com/pricing) |

Read 2026-12-25; PrivacyHawk's prices, jdelete's FAQ and DeleteMe's terms 2026-12-26. † Seen only as a search result of the vendor's own page.
The page itself was not opened.

**An honest reading:**

- **$69 is a middle price, and never "the cheapest".** jdelete, EasyOptOuts and Optery Core cost less, and so does Incogni's first year with its own code.
- **Two people** at $118 are below every known list price here except jdelete, EasyOptOuts and Optery Core. Incogni's code is cheaper too.
- **Four people** at $216 cost more than Incogni's $191.88 and PrivacyHawk's $199.99, and less than Cloaked and DeleteMe. **Five people at $265 cost
  clearly more than Incogni's $191.88**, which covers five.
- **Repeat removals are included in every yearly service** above whose rule we found.
- **Others go back to brokers more often than we do.** Sepia asks each one once.
- **What may set Sepia apart:** the code is open, each letter and reply can be read, and the renewal price is said before the purchase. We
  found no other paid hosted service with open code, which does not prove that there is none.
- **Californians can have part of this for free.** The state's [DROP tool](https://privacy.ca.gov/drop/) sends one request to more than 600 registered brokers. Of the 682
  brokers Sepia emails for a Californian, 587 (86 percent) carry the state registry's tag in our data. Say so to them.
- Nobody has tested Sepia against these services. No page may say that it removes more.

**On the site and in the app no comparison is published today.** `COMPETITORS` in `plans.ts` still holds older figures from third-party
reviews. `comparison()` returns a row only when it has `source` (the vendor's own page) and `checkedAt` (the day someone read it). To
publish the table, open each page again on that day, correct the figures and fill in both fields.

## Store products

One yearly product for each number of people, because Apple and Google sell a subscription once and have no quantity. No one-time product, no
introductory price, no trial. **Made in the live Stripe account on 2026-12-28; not in the app stores yet.** Ten is the most because
Stripe's billing page offers at most ten products to switch between. Details: [billing.md](billing.md#sizes-products-and-entitlements).

| People | App Store | Google Play | Stripe | Price |
|---|---|---|---|---|
| 1 | `sepia_yearly` | `sepia:yearly` | `sepia_yearly_web` | $69 |
| 2 | `sepia_2_yearly` | `sepia_2:yearly` | `sepia_2_yearly_web` | $118 |
| 3 | `sepia_3_yearly` | `sepia_3:yearly` | `sepia_3_yearly_web` | $167 |
| 4 | `sepia_4_yearly` | `sepia_4:yearly` | `sepia_4_yearly_web` | $216 |
| 5 | `sepia_5_yearly` | `sepia_5:yearly` | `sepia_5_yearly_web` | $265 |
| 6 | `sepia_6_yearly` | `sepia_6:yearly` | `sepia_6_yearly_web` | $314 |
| 7 | `sepia_7_yearly` | `sepia_7:yearly` | `sepia_7_yearly_web` | $363 |
| 8 | `sepia_8_yearly` | `sepia_8:yearly` | `sepia_8_yearly_web` | $412 |
| 9 | `sepia_9_yearly` | `sepia_9:yearly` | `sepia_9_yearly_web` | $461 |
| 10 | `sepia_10_yearly` | `sepia_10:yearly` | `sepia_10_yearly_web` | $510 |

- Stripe took ids like these (then without `_web`) in its sandbox. The ids of two stores must
  [never be the same](billing.md#sizes-products-and-entitlements). When Stripe gives ids of its own (`prod_…`), the setting `STRIPE_PRODUCTS` says which is which.
- On the web the number of people is changed on Stripe's billing page, never by a second purchase, which would charge for both.
- `family_yearly` belonged to the old Family plan and is not to be created. The code still reads the name as a plan for 4 people.
