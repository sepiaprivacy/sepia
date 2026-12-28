# The admin panel

For the people who run a hosted Sepia. It shows what works and what does not, over all customers, and has two buttons. It does not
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
the line is written before the answer leaves, and without the line there is no answer. The panel shows the log. Nobody can change or empty it: the database
refuses. It is kept for good, so do not type a name or an address as the reason; a ticket number is best. A reason needs at least 5 characters, among them 3 letters or digits.

## Pages

| Page | What it says |
|---|---|
| Overview | Whether letters go out, and if not why. Email used this month. The alerts of the health check. The last backup. Today's sign-ups, audits, letters and removals. AI spend against the daily stop |
| Sites | Every people-search site and every broker that is reached by a web form, what does not work first. Below it, domains from web searches that look like people-search sites and are not in our catalog: the address only |
| One site | The last 30 days by outcome, the newest tries, the latest check, and how to opt out there |
| Investigator | The last 30 days of `INVESTIGATOR`, over everybody: steps by kind and how they ended, what code did not allow, cards that wait for customers, forms that may have been sent and are not settled, and the AI cost per customer. Counts and money only: no customer and no reason text |
| Customers, one customer | See above. One customer also has the open cards by kind, what failed, the AI cost by kind against the limits, what they pay, and an estimate of what is left |
| Money | An estimate, see below |
| Logs | Failed tries and events of trouble, by kind, site, customer number and day, 90 days back without a day; and the error lines of the last hour. An event has a kind and a time here: its text is encrypted and is not opened |
| Admin log | See above |

Days are UTC days. The demo account of the store reviewers is left out everywhere.

### When does a site work?

From the tries made for real in the last 14 days, the newest ten: it works when at least half of them did. Otherwise it is what
went wrong most often: it asks for a human check, it turns us away, or it changed and could not be read. A search that found nobody
worked. Without a try in 14 days it is "not checked lately". Tries that our own side stopped (the browser was down, its answer was lost,
a limit was reached) do not count. Neither do free audits that failed: they read by plain code only, so what they cannot read says
nothing about the site. Its page and the logs show them as "free audit". `apps/api/src/admin-sites.ts` decides this.

"Since" is the first failure after the last time it worked, from tries or checks. "On and off" means that the newest
try worked and most did not.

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
| Asks for a human check | We never try to pass one. One that goes away by itself within ten seconds does not count |
| Turns us away | "Access denied", too many requests |
| Error on our side | Our browser failed. It says nothing about the site: its state and its picture stay as they were, and it is tried again after two hours |

Checks give way to customers: while a browser is at work the site is not visited, and its turn comes again ten minutes later.

Only the picture of the latest visit that reached the site is kept, encrypted. When a site that worked fails two checks in a row, or works again, the health check's
email to `OPERATOR_EMAIL` says so: all sites in one mail, at most once a day. If every site fails at once, look at our own browser and network first.

Real tries say more than a check, so a check decides the state only where there are no tries lately, or when it found trouble after
the last try that worked.

The parts: `POST /check` in `services/browser/app/check.py`, `apps/api/src/site-checks.ts`, the table `site_checks`.

### Money

Every figure is an estimate. Income is the list price of the plans that were bought and are on now, before tax and refunds. Customers with an
access code, a grant or a test purchase count as paying nothing. AI cost is what the spend ledger says
([spend-limits.md](spend-limits.md)).

Your other costs are not known until you set them. An empty one is shown as not set and left out.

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
