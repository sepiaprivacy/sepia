# Changelog

What changed, for people who run Sepia themselves. Security fixes and new settings are called out so you know when
an update matters. Versions follow `MAJOR.MINOR.PATCH`; releases are tagged `vMAJOR.MINOR.PATCH`.

How to update: [docs/self-host.md](docs/self-host.md#updating).

## Unreleased

### Added

- **What's new, reports, your information and the questions that would help**, for the signed-in app: `GET /api/news`, `/api/asks`, `/api/reports`, `/api/searches/:id`,
  `/api/requests/:ref/report`, `/api/people-search/listings/:id/story` and `/api/information`. Each search and each request has a report with its proof, and each report comes as one
  file to keep. The database gets three small tables by itself. Older apps keep working. [docs/customer-updates.md](docs/customer-updates.md#whats-new).
- **The investigator** (`INVESTIGATOR=off|shadow|on`, off by default): a model leads a person's search step by step, from what was found so
  far, and says why for every step. It sees ids and gaps, never the person's details. Code checks every step and decides who a listing is.
  A second model run checks saved pages without seeing the first one's opinion. When the model is down or its money is used up, the
  search goes on in a fixed order. `INVESTIGATOR_ALLOW` turns it on for single accounts, `INVESTIGATOR_MODEL` picks the model.
- **Removal by the investigator.** Where it is on, it also gets listings taken down: it sends the site's form, opens the link the site mails,
  looks again after some days, writes to the company, or gives you a card with everything ready when a site lets only your own browser in.
  Nothing is sent twice while it is unclear whether the first try arrived. "No longer found" is said only after new searches of the
  site, by the name and place the listing was found under and by those of today. On such a card you can paste the address of a listing you found yourself. With it off, opt-outs run as before.
- **The people-search page answers first**, with the investigator on or off. It opens with where you stand ("We found you on 4 sites. 2 are gone,
  2 were asked to remove you."), says what your agent is doing now and why, and asks you one thing at a time: is this you, a birth year a site insists on, a
  step only your own browser can take. Each listing is one line that says where it stands and opens to its story, its
  picture and all the proof. The other sites are one sentence that opens to the list. Home says the same sentence. What a search engine showed, every step and
  what is planned come with the investigator. `GET /api/people-search` has them as `case`, and says for each listing when it was approved, asked for and seen again.
- **A question about a relative with the same first and last name**, at sign-up and under Details. Their birth year, if you know it, rules out the
  listings that are theirs. They are never searched for. It works with the investigator off too.
- **Web search in our own browser** (`WEB_SEARCH=on`, off by default), as one of the investigator's tools, to find listings on sites that do
  not let us look. On for everybody with removal until they turn it off under Information; a no from before stays a no, and cards that asked are closed with a note. Setup says it in one
  sentence, and the site's privacy policy names the engines. The free audit asks none. Do you have customers? Tell them first. Read "The investigator and web search" in [docs/deploy.md](docs/deploy.md) before you turn it on.
  The browser service gets a new route, `POST /web-search`: update it together with the API. With the investigator, the database gets five new tables and four new columns.
- **Web search finds more and credits less to the wrong person.** The browser service waits for Startpage's "Verifying your request" page, tries a page that did not open
  once more, and follows Google's links to the end. A result counts as the person's only when its title or address does not name somebody else, and pages that list everybody
  of a name are no longer taken for one person. An age or a home in a snippet counts only behind the person's own name; behind anybody else's it is left out. Without a lead, queries go one city at a time, with the age on the open web.
- **Web search runs beside the sites from the start** of a round: name, city and age on the open web, then the closed sites six at a time, FastPeopleSearch and Whitepages first, then earlier
  cities. Google's "too many" pauses it for half an hour, a human check rests an engine for the round. A site with a page for each city is asked for the whole country once and for each city by itself, each with
  its own result. ThatsThem is no longer opened: it belongs to Spokeo, and our search of Spokeo stands for it.
- **What a site did is said as it was**: it asked for a human check, it wants something first (an agreement, an email address, a card, an account, or it sends the search on), or it refused. Three groups in the
  report, the emails, the scan summary and the file to keep, and never "turned us away" for a site that wanted an email address. `totals.wantsFirst` is new, and `turnedAway` counts refusals only. The
  database gets one column (`people_search_results.why`).
- **The broker playbook** (`PLAYBOOK=on|off`, on by default): one shared place for what is known about each company: how to reach it, what its form asks
  for, how it confirms, how requests to it ended. It starts with the facts of the register and the catalog. Customers' cases add to it only with
  `PLAYBOOK_LEARN=on` (the default for a hosted service, off when you run Sepia for yourself). Nothing about a person can enter it, one customer alone changes nothing
  for others, and mail alone never changes where letters go. `pnpm --filter @sepia/api playbook` reads it, corrects it, imports researched facts and
  exports the public ones. The database gets nine tables by itself. [docs/playbook.md](docs/playbook.md).
  Agents read a company's entry before they choose and add to it after every reply, bounce, form and opt-out. A first request goes through the form at once where letters are known to
  get nowhere, and by letter everywhere else. With a model, a strategist proposes better ways; each is tried on one request in five and kept only if it does better. It comes with facts
  read on the public pages of 37 companies.
  **Forms are learned once:** after a form went through, its steps are kept, without anything that was typed, and code sends it for the next person with no model. It stops before
  anything it does not know, and the model goes on from there. Update the browser service together with the API.
  The admin panel has a page for it: what is known about each company, what is weak, what waits for your word, what the strategist proposes and why, the history, and a field to correct
  or add something in plain words. Every change made there is in the admin log.
- **A benchmark on the real sites** (`pnpm benchmark`): what each people-search site and search engine answers today, through the real browser service, and two runs
  compared. Only for a few fixed common names, with limits on visits, queries and money that no option raises, and nothing about anybody is kept ([docs/benchmark.md](docs/benchmark.md)).
- **More sites are read, and the others say what they want.** Sites that search for a minute are waited for, their "I'm not sure" questions are passed, and a result in a new tab is followed. A search
  that takes only what is picked from its own lists, or that is no real form, is filled in too.
  A site that wants an agreement, an email address, a payment card or an account first is shown as that, and no longer as one that could not be read or turned us away. Spokeo, US Phone Book,
  National Public Data and Clustal are also asked for the city itself, not only for the whole country. When the page for the city cannot be read, the report says that the site is only partly searched. The free audit reads Clustal too. InfoTracer is not searched any more: its search passes the name and city on to another company.
  MyLife, 411.com, Addresses.com and PeopleFinders ask for a human check on some days only, so they get one more try some days later. Update the browser service together with the API.
- **The browser service's log no longer holds names.** `BROWSER_USE_LOGGING_LEVEL=warning`, the default, had no effect: at each search that a model did, the log got the task with the person's name and home.
  It also got the signed address of the cloud browser, good for five minutes. Update the browser service, and delete its older logs.
- **Listings that were none.** A relative of the same name, an advertiser's people and links to other lists are no longer taken for a listing, and a person without details no longer gets those of the next one on the page.
- **A search accepts no terms for the person.** Code refuses to press "I agree" on terms of use or a statement about what records are for (FCRA), or to tick such a box. It also sends no search whose
  button says so ("By searching, you agree to our Terms"), by a click or with Enter. Some sites that were searched before end as "wants something first" now. A plain cookie notice may still be closed,
  and "By using this site you agree", which is said to every visitor, stops nothing unless it is about the FCRA.
- **A trial of the investigator** (`pnpm trial`): invented people on invented sites through the real API, database, queues and browser service, with a count of
  wrong answers and forbidden actions. [docs/investigator.md](docs/investigator.md) says how to run it and read it. It can also run with a real model of OpenRouter, up to a limit in dollars.
- **An admin panel** at `/admin` in the web app, for a service you host for others: which people-search sites and broker web forms work, customers by number with
  their progress and AI cost, an estimate of the money, what went wrong, and the hold on letters. It is off until you name who may use it in
  `ADMIN_EMAILS`, and it does not exist when you run Sepia for yourself. An address is shown only after a typed reason, and every
  look at a customer is kept in a log that cannot be changed. New optional settings: `ADMIN_COST_FIXED_MONTH_USD`,
  `ADMIN_COST_PER_SALE_USD`, `ADMIN_COST_PER_SALE_PERCENT`. The database gets one table and a number for each customer by itself.
  [docs/admin.md](docs/admin.md).
- **Site checks**, for the same panel: `SITE_CHECKS=on` opens each people-search site's own search page about once a day, with no name typed,
  and records whether it works, asks for a human check or turns us away. The health check's email says when a site stops working or comes back.
  Off by default. The browser service gets a new route, `POST /check`: update it together with the API. The database gets one table by itself.
- **A record of every people-search search.** For each site, each name searched and each second try Sepia keeps the name and place it
  asked for, when, the web address it reached, what the page said, and the sha256 of the screenshot. It is encrypted, comes with
  `GET /api/people-search`, is in the export (`people-search.json`, `searches`) and goes with the account. The database gets
  one table by itself. Searches made before the update have no such record.
- **Proof behind "gone".** Every look at a listing's own page after an opt-out is kept the same way: the line that decided it, the address,
  the time and the screenshot. The listing shows the last one, the export has them all (`listingChecks`).
- **Each site in the audit and on the people-search page opens to its proof**: name and place searched, time, web address reached, what
  the page said, the screenshot, which opens at full size and can be saved, and its sha256. A search that failed also says why, and whether the name
  was sent at all. The result says what happened: no match shown, asked for a human check, turned us away or
  could not be read, and the summary counts them. Before, the last three were all "could not be read" or "search failed". The browser
  service says "no match" only when the page says so for the name searched, and a site is searched by first and last name, without
  the middle name. Update the API and the browser service together to get all of it.
- "Maria Garcia Lopez" is searched as Lopez and as Garcia Lopez, when the word before the last is a frequent surname.
- A site that asks for a human check or refuses is no longer tried again the same day or the next days. It waits for its next turn.
- **Email that shows the work**, for a service you host for others: the first letters, the first answer, the first deletion, a page
  that is gone, then a note, a week or a month at a time, each written from the database, in the person's own morning and never twice.
  They choose how often, or discreet emails that say only that there is something to read. Every message is kept in the app and in
  the export (`updates.json`), also when you run Sepia yourself, where nothing is emailed. The plan: [docs/customer-updates.md](docs/customer-updates.md).
  **It is off on a hosted service until you set `CUSTOMER_UPDATES=on`** (`UPDATES_ALLOW` turns it on for single addresses first);
  until then only "something needs you" is written, the app says so and offers no pace, and the old weekly summary is gone. `pnpm --filter @sepia/api updates preview <email>`
  shows what an account would get. A plan that renews is announced
  30 days before, whatever that switch says. New optional setting: `POSTMARK_UPDATES_STREAM`. The database gets two tables and one column by itself.
- **Room for sign-in links in the email plan.** With `MAIL_PLAN_PER_MONTH` set, progress email waits from four fifths of the plan and
  letters to brokers from nine tenths, looked at before every email. Only letters: replies are read, forms and opt-outs go on. Both
  go out by themselves next month, or when the number is raised.
- **A Progress page in the app**, in the place of Activity: the list as a drawing that empties, what is new since the last visit, proof that
  can be opened, the dates ahead, what did not work, every message, and reports after 90 days and a year to keep as a PDF. In Settings
  and at the end of setup people choose how often you write. Also when you run Sepia yourself. The log of every step is at `/activity`.
- Every email to a customer has one look now, the site's, sign-in links and plan notices included: light and dark, with the person's own list
  drawn inside the message and nothing loaded from anywhere. The API has a new dependency for that, `sharp`; it comes with the
  image. New and more discreet subjects. An alert on
  the phone waits ten minutes for more cards to join it, comes between 9:00 and 20:00, and at most once a day. A deleted account
  gets one last email.
- **One plan, and people added to it**, for a service you host for others. There is no separate Family plan any more: the plan covers 1
  to 5 people, and what was bought (or what an access code gives) says how many. People are added at once; fewer start at the
  renewal, and then the owner stays covered first and the others in the order they were added. Nobody is removed and nothing is
  deleted. `codes create` takes `--people N`; **codes and plans made for `family` go on working and cover four people**, and
  `--plan sepia|family` still works. The database gets a few empty columns by itself at the next start (`people`, `seats_before`,
  `seats_before_at`, `seats_smaller_at`, `placed_at`); no data is changed. A plan covers its people and one replacement in 12 months, and
  somebody who moves up into a free place on a smaller plan is that replacement. The prices are a start and in one file,
  `packages/core/src/plan.ts` ([docs/PRICING.md](docs/PRICING.md)). Store products and entitlements have new names:
  [docs/billing.md](docs/billing.md#sizes-products-and-entitlements). `FAMILY_BETA` now gives 5 seats, and `PEOPLE_SEARCH_NAMES_PER_YEAR` is 7 unless you set it.
- **Plans can be sold on the web through Stripe Billing**, for a service you host for others, so that Stripe can be the seller and file
  the US sales tax. Nothing is for sale until you set it up: [docs/billing.md](docs/billing.md#stripe) has the steps, for a sandbox first.
  Stripe's own product ids are read from the new setting `STRIPE_PRODUCTS`. With the new `STRIPE_CHECK_KEY`, a restricted key that
  can only read subscriptions, the API sees whether Stripe really sold each web subscription; one that it did not closes the web's
  checkout and alerts you (`ops web-sales`). **The hosted service sells nothing on the web without that key.** The number of people on
  a web plan is changed on Stripe's page and never by a second purchase. A subscription that gives no plan and can still
  be charged (a refund without a cancellation, a renewal the store is still trying) is kept on record beside the plan (new column
  `entitlements.still_billed`): the app sells nothing next to it, and the refund is reported to you. A web build refuses a Stripe sandbox key unless `EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX=1`.
- **One limit on AI work for everybody on a plan**, for a service you host for others. It is a person's own caps ($60 in 12 months, $15
  in 30 days, by default) and $50 and $15 more for each person added, shared, and a part is kept for each of them. New settings:
  `SPEND_CAP_ADDED_YEAR_USD`, `SPEND_CAP_ADDED_MONTH_USD`. New column `spend.payer_key` (added by itself at the next start; no
  data is changed). Spending from before this release counts for the person, and for the household only where it was the
  payer's. Nothing changes for a plan for one person or when you run Sepia for yourself. See
  [docs/spend-limits.md](docs/spend-limits.md#people-on-one-plan-share-one-limit).
- **The iPhone app builds and runs.** `apps/app/scripts/ios-sim.sh` builds it and starts it on a simulator, with no Apple
  account; `pnpm --filter @sepia/api local-stack` is a throwaway API for it. Store builds are set up in `apps/app/eas.json` and
  have not been made yet. For a hosted service, new settings, all optional: `APPLE_TEAM_ID`, `ANDROID_CERT_SHA256`,
  `APP_MIN_VERSION_IOS`, `APP_MIN_VERSION_ANDROID`, `APP_STORE_URL`, `PLAY_STORE_URL`. See
  [docs/deploy.md](docs/deploy.md#the-phone-apps).
- **The Android app is built and tried out on every pull request that touches it** (`.github/workflows/mobile.yml`): on
  GitHub's runners, with no account and no secret. It asks for seven permissions, each explained in
  `apps/app/scripts/android-permissions.json`, and nothing of it goes into a phone's backup. Alerts on Android need Firebase's settings at
  build time: new setting `GOOGLE_SERVICES_JSON`. Pushes now name the channel Android files them under.
- **Purchases on iPhone and Android are ready to be switched on**, and nothing is for sale until the store accounts and keys
  exist. What each store lets its app show, and the exact steps to live: [docs/billing.md](docs/billing.md#the-way-to-live).
  `pnpm --filter @sepia/api store-check` reads a finished setup; `apps/app/scripts/ios-store-test.sh` tries purchases on a
  simulator with no account. The iPhone app takes no access code, and the API refuses one from it: Apple does not allow them.
- **Ready for the stores, except for the accounts.** `apps/app/store` holds the listing, the privacy answers, the review notes and the
  pictures, all made by scripts from the app and its data; [docs/store-review.md](docs/store-review.md) goes through the stores' rules and
  [docs/mobile-release.md](docs/mobile-release.md) through the steps. The site has two new pages, `/delete-account` and `/support`.
- **A demo account for store reviewers** on a service you host for others, off by default. New settings: `REVIEW_EMAIL`, `REVIEW_KEY`. It
  opens with a key instead of an emailed link, holds made-up data, and can send, spend and reach nothing
  ([docs/mobile-release.md](docs/mobile-release.md#reviewer-access)).
- **Signing says who gets your details.** The authorization page now names the outside AI companies' part and asks for agreement to it.
- **Answers of the API are not cached.** Every answer says `no-store` unless its route says otherwise, so no browser and no phone keeps one
  with the session cookie beside it. Screenshots stay in a browser for an hour, as before.
- **The signed authorization and the letters name the zone of their date** ("December 26, 2026 (UTC)"). The text has a new version; what was signed
  before stays as it is.
- **Letters stay in the order they were typed on an iPhone.** Typing fast could put the caret back behind the first letter, a fault
  in React Native. The app has a small native fix for it (`apps/app/modules/caret`).
- **The phone app is at home on a phone.** Home answers first what was done and what needs you. An answer can be taken back for
  five seconds. Text at the largest accessibility sizes fits, VoiceOver reads words instead of capitals, and a tap on an alert
  about someone you manage opens their profile. The web app is unchanged.
- **Access codes: a plan free for a set time, with no store.** `pnpm --filter @sepia/api codes create | list | disable |
  revoke`. A person enters the code at sign-up (or opens its link), in setup, on Pricing or on Your plan. Only for a
  service you host for others (`BILLING_MODE=live`); there are no plans when you run Sepia for yourself. New settings:
  `RATE_LIMIT_CODES_PER_LOGIN`, `RATE_LIMIT_CODES_PER_IP`. See [docs/billing.md](docs/billing.md#access-codes). New
  tables `access_codes` and `access_grants`.
- **The hosted service can open before plans are for sale and before letters start.** `BILLING_MODE=live` no longer needs
  RevenueCat keys (both or neither). The app and the site then show prices, no buy button, and say so. While letters are
  held (`OUTBOUND_PAUSED`, `ops hold-letters on`), Home says that they have not started and start by themselves. The steps:
  [docs/deploy.md](docs/deploy.md#open-sign-ups). New site build settings: `PUBLIC_PLANS_FOR_SALE`, `PUBLIC_LETTERS_HELD`.
- **The operator hears when email stops.** The health check reports a mail provider that refuses to send (its limit is
  reached, the account is blocked) and, with the new setting `MAIL_PLAN_PER_MONTH`, a plan that is nearly used up. `/api/health` says so
  too, for a monitor outside the server. A sign-in link that could not be sent is said on the screen.

- **`scripts/dev.sh --audit`: see where you are listed, with nothing to fill in.** No mailbox, no model key, no account.
  It searches the people-search sites plain code can read, with a browser on your computer when it can, and shows what
  it finds. It can send or submit nothing. `scripts/dev.sh --self` later turns the same install into the full one.
  New setting: `AUDIT_ONLY`. See [docs/self-host.md](docs/self-host.md#just-want-to-see-where-you-are-listed).
- **A way through a long list of namesakes.** The people-search report shows the strongest listings first, three
  "maybe you" per site, and folds the rest. When there are many it asks for the details that would narrow it.

### Changed

- **The signed-in app is new.** Home says in one sentence where you are listed and how much is gone, names the sites, and asks at most one thing. Reports has every search and every
  request with its proof, as a file to keep. Your information shows each thing you gave or did not, who gets to see it, and lets you change or remove it in place. What's new, at the
  top of every page, is the one list of news. Setup has three screens fewer at its end. Nothing is asked twice, and old links lead to the new pages.
- **Fewer listings are called yours without asking.** This also holds with the investigator off. A name that our lists do not know now needs as much proof as a
  common one, and an email address or a phone number alone proves less than before. Such a listing is now a question, "Is this you?". The next search
  judges the listings you have not answered about in this way too.
- **New OpenRouter models are asked not to think at length,** like the ones Sepia already knew. Before, a model newer than our library was slower and
  dearer than it had to be. One that cannot do without is asked again without that wish.
- **Going back to the last release works by hand.** `deploy.sh <older-sha>` goes on without the registry when all images of that release
  are on the server, and the images of the release before the running one are never cleaned up. The steps for a release and for a
  rollback: [docs/deploy.md](docs/deploy.md#releasing-and-going-back).
- **Sign-up and setup look like the site**: paper beside ink, a short centred question, and pictures made of type instead of the
  cartoon. The steps, their order, what you sign and what is sent are the same. The name you type is drawn into the picture
  on your own device; every other record in it is made up, and the page says so. These pages are paper and ink in dark mode too.
- **The spend caps are higher: $15 in 30 days and $60 in 12 months** (before: $3 and $25). **Your `.env` wins:** one that names
  `SPEND_CAP_MONTH_USD`, `SPEND_CAP_YEAR_USD` or `SPEND_CAP_SCAN_SHARE` keeps the old numbers until you change them there. A limit you set at OpenRouter still holds.
- **Removal goes before searching.** Scans may use at most 30 percent of each cap (before: half), also of the daily stop. A people-search
  site that was searched before is searched again about every three months (before: a scan every 30 days), and after 30 days where
  an opt-out was sent, a listing was just removed or one came back within a year. It waits while replies, web forms, opt-outs and confirmation
  links need the money. When you run Sepia yourself, a scan you start still searches every site. New column
  `people_search_listings.returned_at` (added by itself at the next start; no data is changed). See
  [docs/spend-limits.md](docs/spend-limits.md#removal-goes-before-searching).
- **Billing reads RevenueCat better** (only for a service with plans): a Google Play plan is known to be yearly; a test
  purchase never replaces a real plan; events that arrive together are handled in order; a renewal that is a few hours late
  does not switch a plan off; a plan moved to another account by a restore says so to the one that lost it. No new setting.
- **Security: `MAIL_REDIRECT_TO` no longer catches sign-in links on the hosted service**, and the API refuses to start with
  it while sign-ups are open. If you host Sepia for others with this setting on, sign-in links now go to the person who
  asked.
- **With sign-ups open the API refuses `PEOPLE_SEARCH_AI=on`**, and a free account never starts an agent turn: mail to its
  Sepia address is kept and read once it has a plan.
- **Fewer emails.** An account without a plan gets no weekly summary and at most one "needs you" email in 30 days. One
  login gets at most 40 emails about its progress and 40 about its security a month. Confirmation emails have a limit per
  network and per person too, which deleting the account does not reset (`RATE_LIMIT_EMAILS_PER_IP`,
  `RATE_LIMIT_EMAILS_PER_PERSON`).
- **Sign-in links are limited per address and network**, so nobody can lock somebody else out by asking for links to their
  address. New settings: `RATE_LIMIT_SIGN_IN_PER_EMAIL_DAY`, `RATE_LIMIT_SIGN_IN_PER_EMAIL_ALL`,
  `RATE_LIMIT_SIGN_IN_PER_IP_DAY`.
- **Saving a detail judges your listings again at once.** A birth year takes the unanswered listings of people of
  another age out of the report, and past cities, relatives and phone numbers move the ones that fit to the top. Before,
  that took a scan, and listings a detail had ruled out stayed in the report for weeks. A wrong year does no harm: correct
  it, and the listings are back. The next scan of the site deletes the ones that are still ruled out. Details you save
  while a scan runs count in that scan.
- **Self mode: no opt-out before you approve the first letters.** "Yes, that's me" used to send a people-search opt-out
  even before that. The answer is now kept, and the approval, which says how many are waiting, starts them.
- **First letters go out by code.** The day's letters are sent at the start of every agent turn, before any model
  runs. A model that answers in words and calls no tool (a small local one, say) no longer leaves you without
  letters.
- **A people-search opt-out that keeps failing waits days, not hours.** It is tried again after 1, 3 and 7 days and
  then marked as failed. It no longer becomes a "do it yourself" card.
- **A profile has no phone number.** `POST /api/profile` no longer takes `phone`, and the `customers.phone` column
  is dropped by the migration. No letter and no search ever carries one. Phone numbers you add for matching your
  listings are kept as before and never leave your computer or the server.
- **"Other names" must be your own.** Outside self mode an other name has to share your first name or your surname,
  and each one counts against the account's yearly limit of searched names.
- `ops encrypt-existing` also shortens what old sign-in sessions hold (a device label and the network part of the
  IP address), and no longer overwrites a row that changed while it ran.

### Fixed

- **A relative's city, phone number or age is never taken for yours.** On a listing's own page they count only where they are clearly the person's. What stands on
  the line or in the card of somebody else, below any other name, or could be either's, proves nothing. Listings may be asked about that were called yours before. When a listing you approved
  is looked at again, a detail that cannot be told to be yours is not held against it: the removal goes on, and you are not asked twice.
- **No letter, form or link goes out after a yes was taken back.** When an address shows somebody else or your legal name changed, waiting steps for that listing
  are called off, and a letter reads the yes again right before it goes, as forms and links did.
- **One reading of a page by a model no longer deletes a "possible" listing.** Plain code has to read the same, or you are asked.
- **A form that asks for a human check or refuses our browser is not gone back to**, with the investigator off too. Before, it was tried again 1, 3 and 7 days
  later. You get the form on a card, once, ready for your own browser. If something was pressed before the check, Sepia waits for the site's email first, because a request may have
  gone out. Still up after you sent it, it goes to the operator's list. The database gets two columns for this (`form_closed_at`, `form_card_at`), filled from what is known.
- **When the form went out and none of our looks could read the page,** you are asked to look yourself, and the company gets a letter where it takes one. Before, nothing followed.
- A listing whose page answers 404 or 410 and names nobody of that surname counts as gone when it is looked at after an opt-out.
- **An opt-out can no longer make an account, sign in or pay, whatever a model wants.** The browser service refuses the addresses, fields and buttons for that. Update it together with the API.
- **A model that searches a site sees where its links lead.** It never did, so on sites plain code cannot read it had to guess the address of a listing.
  What it reports is now checked against the page: an address or a detail the page does not print is dropped, and a listing it left out is added.
- **A web form is never sent twice in one go.** When a form came back unchanged, a browser model could press "send" again.
- **An update shows at once.** Browsers could keep an old copy of the web app after an update, until a forced reload.
- **An adult who accepted an invitation can finish setup.** Setup told them that removal needs a plan and asked for a code, although the
  household's plan covered them. It now says that removal is on for them.
- **A button in an email leads to its page.** Opened where nobody had signed in before, it led to "Create your account", and after signing in
  to Home. It now asks to sign in and goes on to the page.
- **People-search works without a browser model.** With `MODEL_BASE_URL` set and no `BROWSER_MODEL`, every site failed
  before a browser opened. Plain code now reads a site first, and only the model step is left out. The API no longer
  asks for model searches then, so a scan no longer spends minutes on sites nothing here can read.
- **Two of the seven audit sites no longer fail by chance.** Sepia looked for the search form once, sometimes before the
  page had loaded. It now waits for the form and the page.
- **A second install no longer takes over the first.** Every copy of Sepia used the same Docker project, so a second
  copy for another person replaced the first one's containers and opened its database. The start script now refuses
  that, and [docs/self-host.md](docs/self-host.md#a-household) says how to run one install per person. The images are
  named after the install. For an install without a name of its own nothing changes. A folder copied with its `.env` is
  refused too: the start script writes the install's folder into `.env` as `SEPIA_INSTALL_DIR`.
- **Self mode: early answers are no longer skipped.** Mail that arrived before Sepia first read the mailbox, or while a
  wrong IMAP setting kept it from reading, was passed over. The first read now returns everything since Sepia started.
  A mail server that refuses to search the mailbox is reported like any other mailbox problem, not read as "no mail".
- `scripts/dev.sh --self` changes `PUBLIC_URL`, `EXPO_PUBLIC_API_URL` and `APP_URL` in `.env` to match moved ports.
- The self-hosting guide: commands that work without Node installed, a restore that works for the database and
  the files, the real disk space needed.
- A listing address Sepia already knew is no longer trusted when it shows a different person: you are asked again,
  and nothing is sent on the old approval.
- A reply held until its sender is checked no longer leads to a reminder, a final notice or a complaint packet.
- A reminder sent through a broker's web form no longer restarts the whole response period, and says in the form
  that it is a reminder.
- A complaint packet for a broker reached only through its web form says what was submitted and when. It no longer
  claims "a reminder and a final notice".
- A plan that ends at its normal expiry is now announced in the feed and by email.
- A confirmation link that simply confirms is counted again (the browser service now reports the page it read).
- Every US state can be chosen as the place you live, also one with no privacy law on file. The state now goes into
  the letters and the searches. If you picked "Another US state" before, choose your state under Settings, Edit name
  or place.
- The activity feed, the timeline and the complaint packet no longer show the agent's own commands and codes.
- Follow-up cards about a family member name that person in the text too, not only in the title.
- Taking all optional details out again during setup now deletes them. Before, that step was skipped and they stayed.
- Reloading the web page while a family member's profile is open keeps that profile open.
- A listing that is proven gone is no longer counted as found.
- `scripts/reply.sh` works again in dev mode: it answers through Mailpit.

### For operators

- The health check also emails when requests sit on the stuck list, replies wait for a sender decision, or
  people-search opt-outs were given up on, for three days or more.
- **`ops investigator stop [reason]`** stops the investigator for everybody at once, accounts in `INVESTIGATOR_ALLOW` included, without a restart. `ops investigator start` lets it
  work again, and `ops status` says which it is. `INVESTIGATOR=off` still leaves it on for that list.
- `INVESTIGATOR_ROUND_USD` now counts the removal forms and mailed links of a round too. Paid searching stops sooner for them. No approved removal waits for this limit.
- New commands: `people-search retry <site id>`, `ops clear-stop <profile id>`.
- This update has a database migration: run `pnpm --filter @sepia/api migrate` after updating.

## 0.1.0

The first version with a number. Self-hosting did not work before this one: update, do not stay on an older
checkout.

### Security

- **Self mode: the local API is closed to other websites and devices.** Self mode has no sign-in, and until now any
  web page open in your browser could send commands to `http://localhost:8787`. Every request must now carry a
  local token, be addressed to this computer, and not come from another site. Other devices on your network are no
  longer accepted as the app.
- **Self mode: the browser container no longer receives your whole `.env`.** It used to get the mailbox password,
  the encryption key and the database password. It now gets only its model and browser settings, and in self mode
  it refuses addresses on your own computer and network. That follows `MODE`, so it holds however the stack is
  started.
- **The browser service answers only to names it knows.** It is published on `127.0.0.1`, and had no check of the
  name a request was addressed to, so a web page that pointed its own domain at your computer could have sent it
  jobs. Requests addressed to anything but `localhost`, `127.0.0.1`, `browser` or `host.docker.internal` now get
  400. `BROWSER_ALLOWED_HOSTS` adds names, e.g. the private address of a separate browser server.

### Fixed

- `scripts/dev.sh --self` never came up in Docker, because the API ignored `HOST` in self mode and listened where
  Docker could not reach it.
- Setup could not be finished in self mode: the address confirmation was sent from an address the own-mailbox driver
  refuses. It is now sent from your Sepia mailbox, and that mailbox itself needs no confirmation.
- A letter that bounces is now noticed in self mode. The failure notice in your mailbox moves that broker to its
  web form. Before, the request stayed "waiting".
- A mailbox that stops working (wrong password, IMAP off) now puts a card on the dashboard and shows in
  `/api/health` and in the start script. Before, it failed only in the log. Sending and reading are tracked
  separately: a wrong SMTP setting is not cleared because reading still works, and the card comes back while the
  mailbox is broken.

### Added

- A local model: `MODEL_BASE_URL` points the agent and the browser service at any OpenAI-compatible server (Ollama,
  LM Studio, llama.cpp). Experimental; see the guide for what works worse.
- `scripts/dev.sh --self --own-browser` runs the browser service on your computer with a browser you have installed.
- `scripts/smoke-self.sh` and a CI job test the self-host path from a clean checkout.
- The start script prints the version and tells you when `.env.example` has settings your `.env` lacks.
- `SECURITY.md`, `CONTRIBUTING.md`, `TRADEMARKS.md` and issue templates.

### Changed

- The self-host web image no longer builds the marketing site.
- `scripts/dev.sh --self` writes `PEOPLE_SEARCH_MODE=approve` on first run: an opt-out is submitted only for a
  listing you confirmed as yours.
- Proton Mail Bridge and households are no longer claimed for self-hosting, on the site's
  pricing page either. See "What works and what does not" in the guide.

### New settings

All optional except where noted. Each is explained in `.env.example`.

- `SELF_API_TOKEN` (self mode; the start script generates it. If you start the API another way, one is created
  under `FILES_DIR`, and the web app needs the same value as `EXPO_PUBLIC_SELF_TOKEN`).
- `MODEL_BASE_URL`, `MODEL_API_KEY` (with `MODEL_BASE_URL`, `AGENT_MODEL` is required).
- `BROWSER_BLOCK_PRIVATE` now defaults to `true` in self and cloud mode (the browser service reads `MODE`), and
  to `false` in dev.
- `BROWSER_ALLOWED_HOSTS`, `OWN_BROWSER_PORT`.
- `COMPOSE_PROJECT_NAME`: the name of this install in Docker, needed only for a second install on one computer.
- `COMPOSE_BROWSER_URL`, `IMAP_SECURE`, `IMAP_BACKFILL_DAYS`, `AGENT_MAX_COST_USD` and other settings the code
  already read are now documented.

### If you are updating an older checkout

Run `scripts/dev.sh --self`. It adds `SELF_API_TOKEN` to your `.env` and rebuilds the web app with it. If you
relied on the browser container reading other values from `.env`, name them in `docker-compose.yml`.

An existing `.env` keeps its `PEOPLE_SEARCH_MODE`. If it says `dry_run`, nothing is submitted to people-search
sites; set `approve` to have Sepia opt you out of the listings you confirm.
