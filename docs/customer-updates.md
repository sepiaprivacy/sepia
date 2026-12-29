# Telling customers what was done for them

The plan for every email and phone alert a customer gets about their own account, and how the code carries it out. For the
owner, who decides what it should say, and for contributors, who change it.

## The idea: one drawing that empties

Every customer has a drawing of their own: the globe from the front of the site, with one word on it for each company on
their list. A word is struck through when we write, and disappears when the company says it deleted them. A ring around it
has one solid stretch for each people-search page that shows them, and only dots are left of it when we opened the page again and
they are gone.
Every message is that drawing as it stands today, plus one proof they can open and the next date somebody has to answer by.
On day one it is full. Month by month it empties.

The page, the email and the report are the same thing: one set of functions counts and writes for all three.

## What a message may say

- **Only what the data shows.** "Sent" is not "removed". "No record found" is not a deletion. A page we opened again and
  found empty ("we checked") is told apart from a company saying so ("they say"). In the drawing, only a company's own word
  that it deleted the person empties a place.
- **Gone needs proof.** A page counts as gone only with the event that is written when it was read again. "We asked" is said only when
  an opt-out for it went out before. A listing that was settled because its site was switched off is neither up nor gone.
- **Silence is claimed only of who was silent.** A company that wrote anything before we chased it "let the date pass without a final
  answer". "Did not answer" and "ignored us twice" are for those that wrote nothing.
- **Their word and our check are never one number** without the split beside it: "11 down this week. 9 by their word, 2 we checked."
- **"In all" counts companies, not states.** A yearly round opens requests again. What a company said before still counts, a second
  yes is "confirmed again", and the key under the drawing says how many of the open ones were asked again.
- **The first sentence is a fact**, never a sentence about the email: "The first answers are due March 20."
- **Bad news has its line on the best day.** A page that came back or a request we could not finish is never left out.
- **When nothing moved, the dates are the message**: who still has time, and until when. With no change, no date ahead and
  no search planned, nothing is sent.
- **Numbers come from the database**, counted by company or by page. A company that writes three times answered once.
- **No work is invented.** No effort numbers, no hours saved, no offers, no prices.
- **Data removal, never "identity protection".** Short and dry: "One down." "They asked for your ID. We said no." No
  exclamation marks, no emoji. A test reads every message for this (`updates-rules.test.ts`).

## What a message may not give away

Some customers hide from somebody. So:

- The subject, the headline and the first sentence are all a locked phone shows. They say nothing about the person, and an
  invisible run of blanks after them ends the preview there.
- No email or alert holds a name, a place, a phone number, a birth year, a company, a site, a request number or anything a
  listing showed. The one exception is an invitation: it names who asks, in the body.
- Nothing loads from a server. The logo and the drawing are inside the message. The words on the drawing are kinds of data
  brokers trade ("ADDRESS", "VOTER"), the same for everybody and nobody's own. There is no open tracking and no
  link tracking, and we do not know who opened what.
- Every link opens the app after sign-in, and is the same for everybody. The one exception is the link that stops updates:
  all it can do is stop them, and its page names nobody.
- Another adult in the household is never mentioned. Somebody the reader manages is "someone you manage, added March 3".

## The arc

**The first day**: the audit is ready, and the first letters are out. A welcome only when the audit takes longer than 15
minutes. By the evening the person has seen the pages that show them, can read a real letter in their name, and knows the
first answer date.

**The first week** (days 2 to 7): a short note on weekday mornings with an answer, a result, a form that went through or a push-back.
Letters alone are worth two of those mornings, the first and the last, each with the running total ("40 of 682 written to").
**Week two**: the same, without a note about letters alone.
**Day 15 to 90**: once a week, always, on the weekday the first letters went out (Monday if that was a weekend).
**Day 91**: the 90-day report. **After that**: once a month, on the first such weekday, and one single message when something
is confirmed or comes back. While a new round of letters is open it is weekly again. **Four weeks before the plan year
ends**: the year in one page, two days after the plan email that names the date.

The days count from the reader's own first letter. Somebody they manage sets them only when the reader has no letters of their own,
and then there is no 90-day report, because it is written about the reader.

Four things do not wait for the morning: the first answer, the first deletion, the first page gone and the last one. At
most one of these a day. In the morning they take the regular message with them, so nobody gets two.

### How a busy day becomes one message

Each message takes everything since the last regular one. The strongest fact gives the subject and the headline: page
gone, deletion, page came back, push-back, answers, forms, letters. The rest are lines in a fixed order without the zeros.
If something needs the person, that leads the morning in place of a second email (with the pace "only what needs me" it comes by
itself, because the rest is only kept). Weekend work is told on Monday.

### Limits

One regular message a day. A number of updates a month that no pace reaches by itself (25 at the right pace, 31 for one daily note, 93
for everything: `UPDATES_PER_MONTH`), so only a loop gets there; past it messages are kept in the app. Questions, first results and
the two reports go out all the same. Nothing between 21:00 and 8:00 where they live, looked at again for each person. Account
email is counted apart and is never held back.

## The messages

| # | Message | Subject | When |
|---|---|---|---|
| 01 | Sign-in link | Your sign-in link | At once |
| 02 | Welcome | Your search is running | 15 minutes into a first audit that is still running |
| 03 | Setup stopped | You were nearly done | The next weekday morning, once ever |
| 04 | Audit ready | Your audit is ready, Your audit could not finish | At once in waking hours |
| 05 | First letters | Your first letters are out | When the first batch is out |
| 06 | Letters on hold | Your letters are waiting | Two hours after approval while sending is on hold, once |
| 07 | Morning note | "40 of 682 written to", "3 answers came in", "5 down so far", "They asked for your ID. We said no." | See the arc |
| 08 | First answer | The first answer is in | Same day |
| 09 | First deletion | One down | Same day, only when the company wrote it to us |
| 10 | Page gone | We looked again. It is gone. The last page is gone | Same day for the first and the last one |
| 11 | Page came back | One came back | The next weekday morning |
| 12 | Needs you | 2 things need you | The next morning if the app was not opened since, again after 3 days, a last time after 10 |
| 13 | Week | 11 down this week | See the arc |
| 14 | Quiet week | Nothing moved this week | In place of 13 |
| 15 | Dates arrive | Time is up for 84, Our final notices are out | In place of 13, once each, when the reminders or notices really went |
| 16 | Complaint ready | Your complaint is ready | As 12 |
| 17 | Month | 6 down this month, A quiet month. We looked. | See the arc. "We looked" only when a search finished |
| 18 | 90 days | Your first 90 days | Day 91 |
| 19 | Year | Your year, in one page | 28 days before the plan year ends |
| 20 | Our side stands still | Sending has stopped for now, Web forms have stopped for now, Part of the work is waiting | After three days, once for each time. One line when it runs again |
| 21 | Someone they manage | An update for someone you manage | Part of the reader's own message; leads it when they have nothing new of their own |
| 22 | Plan | Your plan has ended, will not renew, ends on March 15, was moved. There is a problem with your plan | At once, 14 days before an end, and always 30 days before a renewal |
| 23 | Late answer | One more answered | A result for letters sent before the plan ended, at most weekly |
| 24 | Invitation | You have an invitation | At once |
| 25 | Security | New sign-in to your account, Your data was downloaded, A name was changed, An authorization was withdrawn | At once, at any hour |
| 26 | Goodbye | Your account is deleted | Right after a deletion |
| 27 | Discreet | An update is ready, Something needs an answer, About your account | In place of every message above but the sign-in link |
| 28 | Alerts | "Something in your account needs you.", "There is a result to see." | 9:00 to 20:00, one a day of each kind |

To read them all, account email and discreet mode included, with made-up numbers and people:
`pnpm --filter @sepia/api updates samples <folder>`, then open `index.html`. Each is there at the width of a desk and of a phone; switch
the computer to dark mode to see the other half.

## What the person chooses

**How often**: the right pace (default), everything as it happens (at most three a day), one daily note, once a week, only
what needs me. **Discreet emails**: for anybody who shares a phone, a screen or an inbox. The sender is "Account updates",
the text is plain, with no name of ours, no logo, no number and no link, and alerts are off. What it cannot hide: the
sending address and the app on the phone still carry our name, and Settings has to say so. Three things are said in it all the same,
without a name: the day a plan renews or ends, a charge that failed, and that a deleted account is closed (`AccountMail.discreet`). **Alerts**: "needs you" and
"results", each with its own switch.

Every update has two links: change how often (Settings, after sign-in) and stop these updates. The second opens a page with
one button, so a mail filter that follows links switches nothing off. The unsubscribe button of Gmail, Yahoo and Apple Mail
works by a POST to the same address (RFC 8058). Stopping never touches sign-in, security or plan email.

Nothing is lost by choosing less: every message is written all the same and kept in the app.

**Updates are not marketing.** Product news is opt-in, with its own consent, domain, stream and unsubscribe
(docs/marketing.md). Neither list ever changes the other.

## When it stops

- **A plan that renews** is announced 30 days before, always: whatever the pace, with updates switched off, paused, before setup is
  finished, and also when an earlier email bounced. Nobody may learn of a charge from a card statement.
- **Paused**: nothing else is written. When the work resumes, the next message starts where the last one ended.
- **The plan ended**: the regular messages stop. What still happens: a deletion or a page gone for a letter sent before the
  end is told, at most once a week, and questions about replies are asked.
- **Deleted**: every message goes with the account, and one goodbye is sent.
- **The address bounces**: updates stop and the app says why. A spam report also counts as "stop these updates".
- **The mail plan runs short** (`MAIL_PLAN_PER_MONTH`): updates wait from four fifths of it, letters to brokers from nine
  tenths. Letters alone: replies are read, forms and opt-outs go on. The last tenth is for sign-in links, security and plans. The room is looked at before every single email, and when the
  provider refuses to send, the run stops emailing. Both go on when there is room, and nothing is lost.

## Never twice

`customer_updates` holds one row per message, `customer_update_keys` what each one used up: its name (`first-deletion`) and
its slot (`regular:2027-02-09`). The keys are taken in one transaction before the email is sent, so a second run at the
same moment, or after a restart, finds them taken. The row remembers what was told, by request and time, so the next message
starts exactly where it ended. The weekly and the monthly message are the exception: their words are "this week", so they count the whole
week, also what a note already told in it.

- A send the provider refused, or that never got a connection, gives its keys back. It is tried again after 10 minutes, then 20, up
  to 4 hours, and written anew from what is true then.
- Where nobody can know whether it went out (the line broke, the provider answered with an error of its own, the process died), the
  message stays claimed. It is not sent again, and the Postmark driver does not repeat it either (`MailSendError.maybeSent`); what it
  held is told in the next message. The one exception is the email about a plan's date: it is tried again the next day.
- Milestones (10, 50, 100, 200 …) are keys too, so each is announced once.
- Accounts from before this ledger: what the old weekly summary told is not told again.

## In the app

**What's new** (`/whats-new`, at the top right of every place) is the one list of news: what happened since they last looked, each with its day, its
proof and, where it is true, the email or alert that told it; then what they have seen, by month; and what comes next. `/progress` and `/activity`,
which emails and alerts use, lead there. Home says today's numbers (never those of the last message, whose "this week" is over).
`/report/ninety_days` and `/report/year` are in Reports, in two copies, "mine, with names" and "to show somebody", and a browser saves either
as a PDF. Every message is kept in full (`/messages`, `/update/:id`). Settings has the pace, discreet emails and the two kinds of alert; the last
step of setup says how often and leads to the choice. The drawing is in the emails only. The screens are in `apps/app/app` and `apps/app/src/updates`.

`GET /api/progress` is the whole progress page: the counts and the drawing, one entry per company, what is new since the
page was last read, proof with results first and letters last (a letter, a reply with the sentence we rely on, a form, a page before it was gone),
the dates ahead, what did not work, and every message.
`GET /api/progress/updates/:id` is one message in full. `GET /api/progress/report/ninety_days` and `/year` are the reports:
`message` alone is the copy to show somebody (numbers only); `confirmations` and `pages` add the company names for the
person's own copy. The types are in `packages/contracts` under "Progress".

The page acts on the open profile. Messages belong to the login, so a dependent's page shows none, and another adult's page
is never reachable (`apps/api/src/tenancy.ts`).

The app reports its time zone with `GET /api/me?tz=America/Denver`. Until it does, the main zone of the person's state or
country is used.

### What's new

`GET /api/news` is the list of everything that happened for the open profile, newest first: a page gone or back, what a company
answered, an ID we refused, letters, removals asked for, searches, questions, what did not work, and what stood still on our side.
`apps/api/src/news.ts` makes it from the same record as the emails, so the two agree.

- Things of one kind on one day are one item, with everything it stands for in `about`. Letters and answers that are new are one for the whole
  time since the marker (`from` is the oldest in it, `at` the newest); once read they stand by their day. What came after the reader's marker is kept apart from
  what was read, so nothing that was read turns new again. Pages and companies never share a number.
- The marker is kept for each login *and* profile (`news_reads`): two people who manage one parent do not mark it for each other.
  `POST /api/progress/seen` takes `{ upTo }`, the newest item that was on screen. It never moves back.
- `email` names the message that told an item. It is there only when that message was sent, to this login, and told all of it
  (`customer_updates.told`). A message that was only kept in the app is not an email. `alerted`: an alert about it went to a phone.
- A sentence holds no date and no day's name. The time stands beside it, and the app says the day.

### Questions in the app

`GET /api/asks` is what would help most right now, strongest first (`apps/api/src/asks.ts`): what the work cannot go on without, pages that wait
for a yes, a detail a site insists on, pages that may be theirs (grouped by the place we do not know), cards, gaps in the details, and what can
wait. Each says why, from what was really found, and what the answer changes. Where nothing found speaks for a question, it is not
asked. The one exception is another name, which no search can show us by itself.

- "Not now" is a month and "Do not ask again", offered after it, is for good (`ask_dismissals`). Nothing put away comes back early or is emailed.
  `put` lists what is put away, and each can be asked again (`POST /api/asks/recall`). What the
  work cannot go on without cannot be put away. A key holds a kind and a keyed hash, never a name or a city.
- An answer about pages (`POST /api/asks/answer`) names the pages that were on screen and holds for exactly those. If the question has changed
  since, it is refused and nothing happens.

### Reports, and files to keep

`GET /api/reports` lists them: every search, every page we work on (`askedAt` is null until a site was asked), every company. Each company is in exactly
one part, so the parts add up to the list. How many still have time to answer is one number everywhere: `stillInTime` in `packages/contracts`. One of each opens as a report: `GET /api/searches/:id`, `GET /api/people-search/listings/:id/story`,
`GET /api/requests/:ref/report`. They are dated steps with the thing itself behind each one: the letter, the reply with the words we rely on
marked, the form as sent, the page as we saw it. No step is filled in between.

A search keeps which pages it showed that day (`people_search_sightings`), so its report does not change when later ones run. "Gone" is
of today. A page that turned out to be somebody else's leaves no trace in it but the name of the site.

With `/file` behind the address, each comes as one web page to keep: words, letters in full and pictures inside it, no script, nothing
fetched, with the sha256 of each picture beside it. It is always a download. Print it for a PDF. At most 30 MB of pictures go into one.

### Your information

`GET /api/information` shows each thing we know about somebody, given or missing, by who gets to see it. The registry of personal fields
(`packages/core/src/fields.ts`) decides that, not the page. An address that is in no letter stands under "No company and no site sees this". `POST
/api/information/trail` counts who has had one item so far, from the letters, forms and searches themselves, and brings the last letter
with the words marked. `POST /api/information/remove` takes exactly one item away. The name and the sign-in address stay.

## Where the code is

| File (`apps/api/src`) | What it does |
|---|---|
| `notices.ts` | Decides what is due, for whom and when; sends it once; alerts; security email; the dry run |
| `notice-facts.ts` | Counts. Pure functions over one profile's record (`packages/db/src/updates.ts` reads it) |
| `notice-words.ts` | Every sentence |
| `notice-email.ts` | The layout and its blocks, the text part, discreet mode, account email |
| `notice-picture.ts` | The pictures inside an email, the drawing among them |
| `account-words.ts` | Every sentence of account email: signing in, invitations, security, plans, goodbye |
| `notice-samples.ts` | Every email with made-up numbers and people |
| `notice-story.ts` | The made-up customer behind them, moved through a year by the real state machine and the real decisions |
| `progress.ts` | The page, the 90-day and yearly reports, the stop link |
| `news.ts`, `asks.ts`, `information.ts` | What's new, the questions that would help, your information |
| `searches.ts`, `stories.ts`, `report-file.ts` | The report of a search, of a page and of a company, and each as a file |
| `pages.ts`, `voice.ts` | Where a page stands today, and whom a sentence is about: one reading for all of the above |
| `time-zone.ts` | Whose morning it is |
| `push.ts` | The fixed sentences of the alerts, and Expo |

The job is `updates-tick`, every ten minutes. Tests: `updates-rules.test.ts` and `updates-email.test.ts` (no
database), `updates.test.ts`, `signed-in.test.ts`, `signed-in-scenes.test.ts` (every state of the app as a made-up account), `packages/brand/test/list-globe.test.ts` and `apps/app/test/updates.test.ts`.

To add a message: count it in `notice-facts.ts` from something that really exists, write it in `notice-words.ts`, decide its
moment and its key in `notices.ts` `dueNow`, add a sample (from the one customer in `notice-story.ts`), and test when it comes, that it comes once, and that it stays
silent when the fact is not there.

## Looking before anything is sent

```
pnpm --filter @sepia/api updates preview <email or id> [--at 2027-02-09T16:10:00Z]   what would go now, and why not
pnpm --filter @sepia/api updates render  <email or id> <folder>                      every message its numbers can fill
pnpm --filter @sepia/api updates samples --mailpit                                   all of them into Mailpit (dev)
pnpm --filter @sepia/api updates status                                              this week, and the mail plan
```

None of these sends to a customer or marks anything as told.

## Switching it on

`CUSTOMER_UPDATES` is off in cloud until the operator turns it on. While it is off only "needs you" is written, as before. The app says
so: `Me.notifications.updates` is false for whoever gets no updates, and then setup, Settings and What's new offer no pace and
promise no email but that one. `UPDATES_ALLOW` turns both on for single addresses. Whoever has had the app open since is not told that their
audit or first letters are "ready" half a day later or more.

1. The app with the progress page and the choices is live, on the web at least. Every update links there, and `/progress` is
   not among the addresses an older app on a phone opens, so those people get it in their browser.
2. The mail plan fits. Nearly all mail in a customer's first month is letters, `LETTERS_PER_DAY` a day, and a provider's free plan is
   used up within days ("How much mail"). Set `MAIL_PLAN_PER_MONTH` to what the plan includes.
3. Make a transactional stream for updates at Postmark and set `POSTMARK_UPDATES_STREAM`, so a spam report about an update
   never blocks a sign-in link. Ask Postmark whether a weekly summary with our own one-click header belongs on it. Point the
   bounce and complaint webhook of that stream, or of `outbound` while there is none, at the same address as the others (docs/deploy.md
   "Switch-over", step 4). Without it nobody hears of a spam report.
4. Read every sample in Mailpit, then in Gmail, Apple Mail and Outlook, light and dark.
5. `UPDATES_ALLOW=<your own address>` for a while, then `CUSTOMER_UPDATES=on`. The same switch turns it all off again
   without touching sign-in, security or plan email.
6. The privacy page and the store notes name what is stored: the messages and the time zone.

## How much mail

Counted by moving one made-up customer through a year with the real rules (`notice-story.ts`: 682 companies, 17 pages; what the
companies answer is made up), to be corrected from live testing. For one adult with a plan:

| Pace | First 30 days | Days 31 to 90 | First year |
|---|---|---|---|
| The right pace | 16 | 11 | about 45 |
| Everything as it happens | about 90 | about 160 | about 270 |
| One daily note | 23 | 44 | about 85 |
| Once a week | 7 | 10 | about 60 |
| Only what needs me | 1 or 2 | 1 | 2 to 5 |

Two or three account emails come on top (sign-in links, the plan). A free audit gets two or three in all. Against the letters it is
little: first letters go out at `LETTERS_PER_DAY` until the list is through, and reminders and final notices follow at their deadlines. So
**size the email plan by the letters**. Progress email waits from four fifths of `MAIL_PLAN_PER_MONTH` and letters from nine tenths; `updates
status` says how much of it is used. Raise the number with the plan.

## How we know it works

No opens and no clicks are measured, so none of this uses them.

- Numbers in a random sample, counted again by hand: no differences. A wrong "gone" or "deleted" stops that message.
- Everybody with a plan heard from us within 8 days in the first 90 days, and within 32 days after that.
- First letters to message 05: 15 minutes, in waking hours.
- From the ledger: no fact told twice, no failed send left alone, no message without a change, a date or a search.
- How many change the pace or stop, and at which message. More than 5 in 100 stopping in the first month is too much.
- Spam reports on the updates stream below 1 in 1,000.
- Ask five people after two weeks what Sepia has done for them so far. They should know without opening the app.

## How it looks

The site, in one column of 600 pixels (`docs/CONVENTIONS.md` "The look of customer email"):

- Paper: the line logo, a large centered headline in ink and grey, one sentence. Then the paper runs into ink, as between the
  scenes of the site.
- On ink, what the message is about: the drawing with its key, or the number (the audit), or the dates (a quiet week). A
  message that is about none of these has no ink but the foot.
- Paper again: the facts, and one button. The foot says why it came and how to change it.

The blocks, chosen with `UpdateSection.look` and `UpdateLine` (packages/contracts), and drawn by the email, the app and the
printed report alike:

| Block | For | How |
|---|---|---|
| A line that fills up | "550 of 682 written to" | `of`. It is full only when all of it is done |
| Day one beside today | The 90 days | `was` |
| A receipt | What went out, when, accepted by whom, answer by when | `look: 'receipt'` |
| Before and after | Our letter and their reply; the page then and now | `look: 'change'`: two dated moments |
| Dates to wait for | The next answers | `look: 'dates'` |
| One large number | What the audit found, how many reminders or final notices went out | `look: 'figure'` |

**The drawing** is made when the message is sent (`packages/brand/src/list-globe.ts`, `notice-picture.ts`), from the person's own
counts: one mark for each, all of them on the side that can be seen. It counts what it drew, and an email whose drawing does not
match its numbers goes without one. A place that emptied stays empty, so month three is day one with holes in it. When a new yearly
round is open the places of the companies that are asked again fill up again, and the key says that they had said yes. A picture is
70 to 140 KB, is kept for the next person with the same numbers, and is made in pieces so that the API answers in between. If drawing fails, the words are complete: the key under it says the same.

**Dark mode**: the page turns to ink and what was ink on paper is paper on ink (Apple Mail and others that read it). Gmail changes
colors in its own way, which has to be looked at in Gmail itself. **Pictures off, or Outlook on Windows**: tables, solid
colors and words are enough. **Discreet** has none of this.

The pictures that never change come from `apps/api/scripts/email-pictures.ts` (the logo twice and the edge); the outlines of
the letters on the drawing from `packages/brand/scripts/build-glyphs.mjs`.

## Not built yet

- A line in the inviter's next message that an invitation was accepted. A card whose link runs out the same day.
- "Renewed": the store's own receipt says it.
- A phone saves a report as text. The PDF is made by a browser.
- Whether the renewal date must be announced earlier or differently in some US states has to be checked before launch.
- A sending domain without our name in it, for discreet mode, if customers ask for it.
