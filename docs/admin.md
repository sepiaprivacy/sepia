# The admin panel

For the people who run a hosted Sepia. It answers a few questions over all customers, and has two buttons. It does not
exist when you run Sepia for yourself: there is no sign-in there to put it behind.

It is at `/admin` in the web app, and not in the phone apps. Nothing in the app links to it. Sign in at `/sign-in?next=/admin`, then keep
a bookmark. The API is `/api/admin` (`apps/api/src/admin.ts`). Every answer has a type in `packages/contracts/src/admin.ts`.

## Who gets in

Put the addresses in `ADMIN_EMAILS`, separated by commas, and restart the API. Whole addresses only: a domain is refused.

- They sign in like everybody else. The address must be verified.
- The panel can be used for 12 hours after signing in. Then it asks to sign in again (`401 sign_in_again`).
- Everybody else gets the answer of a page that does not exist, signed in or not.
- All of this is checked on the server, for every call. Nothing is cached.
- The panel's screens are a file of their own. The web app loads it only after the server let the person in.
- To end somebody's access, take the address off the list and restart.

Whoever can read an admin's mailbox can sign in as them. Use addresses that have two-step sign-in at the mail provider.

## What it shows of customers

A customer is a number, with the plan, how many people it is for, the month they joined, where the work stands, counts, and what the
AI work cost. No list and no page shows a name, an address, a letter, a card's text or a picture of a listing.

The address of one customer is shown after you type a reason, and nothing else with it. A dependent has no address: they have no sign-in.

**The admin log** has a line for every customer opened, every address asked for (also when it was refused or went wrong) and
every button pressed: who, what, when, which customer or site, the reason, and how it ended. For a customer or an address
the line is written before the answer leaves, and without the line there is no answer. The panel shows the log under Activity. Nobody can change or empty it: the database
refuses. It is kept for good, so do not type a name or an address as the reason; a ticket number is best. A reason needs at least 5 characters, among them 3 letters or digits.

## Pages

Every page opens with its answer in a sentence or two, written from the data. Below it is only what supports the answer or can be acted on. What
is not there is left out, and is no "0" or "never".

| Page | The question | What is on it |
|---|---|---|
| Today | Is anything broken, and do I have to do something? | The worst thing by its name, then what needs you: what happened, why it matters, and one thing to do. What was done today. Limits when three quarters are used. The hold on letters |
| Sites | Which sites can we search and remove from, which not, since when, why? | Sites with a problem first, with an answer for Search and one for Remove. Then a line for each that works, and for each that opens and was not searched yet. What nobody tried is folded. Web forms of brokers have a part of their own. Last, sites that web searches showed and our catalog does not have: the address only |
| One site | Does it work, and how do we know? | The picture of the last visit, what happened there (checks and customers' tries in one list), how a removal goes, "Check now" |
| Customers | What does each pay, cost and leave, and are they being served? | Those that need a look first, in words. Number, plan, "12 of 40 removed", what they pay a year, and what they cost and leave so far. Above them, how the agent that works on people-search sites gets on |
| One customer | The same for one | What waits and for whom, the money in a line that adds up, what was done and what failed by day, the address on request |
| Money | What comes in, what goes out, what is left? | One sum for a month once somebody pays, the costs that are not counted yet, what the AI work was for and what a case costs, who pays and who does not |
| Activity | What happened? | For looking something up: failed tries, events of trouble and the admin log as one list |

Times are in the reader's own time zone, and "today" is the reader's day. The daily stop on AI spend goes by the UTC day. The demo
account of the store reviewers is left out everywhere.

**What needs you** comes from the health check (`apps/api/src/ops.ts`). `apps/app/src/admin/needs.ts` has the words for each alert, and a test fails when
one has none. The worst comes first. Where the fix is on the server, "Copy the fix instructions" copies the check's own text with the numbers and commands. Sites that changed, a
hold that is on and customers at their AI limit are said elsewhere on the page.

**How the agent gets on** is a few sentences, from counts over everybody and without a page of its own (`apps/api/src/admin-cases.ts`): cases that run now and in the last 30 days, cases that are stuck,
steps only the customer can take, removal requests nobody knows arrived, and steps our rules refused. It is not there while the [investigator](investigator.md) worked on nobody. A case is
stuck when its round should have ended two hours ago. Nothing moves it on by itself then, so the health check reports it and it is on Today.

**A customer needs a look** when a request is stuck, when a removal was given up on, when their AI work waits at a limit, or when they pay and cost more than that.

**Activity** takes a site's name, a customer's number, a word such as letters, replies or removals, and a day. The same trouble on one day is one line, with every customer it hit. Trouble goes back 90 days unless
a day is given, the admin log to its first line. An event has a kind and a time here: its text is encrypted and is not opened. A button that changes something is
written to the admin log before and after; the list shows the two as one line, and says so when the second is missing.

The sentences are functions with tests (`say.ts`, `needs.ts` and `timeline.ts` in `apps/app/src/admin`, `apps/app/test/admin.test.ts`). With
`EXPO_PUBLIC_API_MOCK=1` the panel runs on made-up data in three states: `/admin?scene=today`, `trouble` and `busy`.

### When does a site work?

From the tries made for real in the last 14 days, the newest ten: it works when at least half of them did. Otherwise it is what
went wrong most often: it asks for a human check, it turns us away, or it changed and could not be read. A search that found nobody
worked. Without a try in 14 days it is "not tried lately", or "not tried yet". Tries that our own side stopped (the browser was down, its answer was lost,
a limit was reached) do not count. Neither do free audits that failed: they read by plain code only, so what they cannot read says
nothing about the site. Its page and the activity show them as a free audit. `apps/api/src/admin-sites.ts` decides this.

How long it has not worked counts from the first failure after the last time it worked, from tries or checks. "On and off" means that the newest
try worked and most did not. How long it has worked counts from the first success after the last failure, and is named from two days on. Before that the page says when it last worked.

"Works" needs a search, a form or a removal request that went through in the last 30 days. A site that only a check has seen "opens for us". A removal request that a site accepted
is not yet a listing that is gone: "removed" counts only listings seen gone and requests a broker finished.

The state of a people-search site is about its search. Its opt-out form has a state of its own.

### Site checks

Off until you set `SITE_CHECKS=on`. Then each active people-search site's own search page is opened about once a day: one site every ten
minutes at most, one visit at a time. Broker forms are not checked.

A visit is plain code, without a model. It types no name, presses nothing and carries no customer's data: the request has no place for
any. Where the catalog has only the address of a results page, or no search page, the site's front page is opened. A visit ends as one of these:

| Result | What it means |
|---|---|
| Works | It opens, and the search form can be read. That is not yet a search that works |
| Unreadable | It opens without a search form that code can read, or it does not open: not found, an error of the site, no answer, moved to another site |
| Asks for a human check | One that goes away by itself within ten seconds does not count |
| Turns us away | "Access denied", too many requests |
| Error on our side | Our browser failed. It says nothing about the site: its state and its picture stay as they were, and it is tried again after two hours |

Checks give way to customers: while a browser is at work the site is not visited, and its turn comes again ten minutes later.

Only the picture of the latest visit that reached the site is kept, encrypted. When a site that worked fails two checks in a row, or works again, the health check's
email to `OPERATOR_EMAIL` says so: all sites in one mail, at most once a day. If every site fails at once, look at our own browser and network first.

Real tries say more than a check, so a check decides the state only where there are no tries lately, or when it found trouble after
the last try that worked.

The parts: `POST /check` in `services/browser/app/check.py`, `apps/api/src/site-checks.ts`, the table `site_checks`.

### Money

Every figure is an estimate. A month's income is a twelfth of the list price of the plans that were bought and are on now, before tax and refunds. Customers with an
access code, a grant or a test purchase count as paying nothing. AI cost is what the spend ledger says
([spend-limits.md](spend-limits.md)).

Your other costs are not known until you set them. An empty one is left out of the sum, and the page says so beside what is left. "Copy what to set" copies the names.

| Setting | What |
|---|---|
| `ADMIN_COST_FIXED_MONTH_USD` | What the service costs a month, whoever uses it |
| `ADMIN_COST_PER_SALE_USD` | The fixed part of each yearly sale |
| `ADMIN_COST_PER_SALE_PERCENT` | The percent of each yearly sale |

## Buttons

- **Hold or resume letters.** The same switch as `ops hold-letters` ([deploy.md](deploy.md#when-something-is-wrong)). It needs a reason and a
  confirmation. A hold set with `OUTBOUND_PAUSED` can only be ended in the environment.
- **Check this site now.** People-search sites only, with `SITE_CHECKS=on`. While another check runs, or while the browsers are at work for
  customers, it says so and the site is not visited.
