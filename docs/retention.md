# What Sepia keeps, and for how long

This page lists every place personal data is stored and when it goes. The periods here are what the code does:
`apps/api/src/retention.ts` (the daily job), `apps/api/src/account.ts` (account deletion), `apps/api/src/inbound-copy.ts`
(inbound mail), `infra/tofu` (bucket rules) and `deploy/backup` (backups). Change the code and this page together,
and the privacy policy with them.

## Kept while the account exists

Deleted when the person deletes their account, or a guardian deletes a dependent (`deleteProfileEverywhere`).

"Encrypted: yes" is true for everything written by the current release. Cards, activity lines, form runs, message
sender and recipient and the authorization's IP address and browser were stored readable by earlier releases. Those
older rows are encrypted by running `pnpm --filter @sepia/api ops encrypt-existing` once after deploying (docs/deploy.md,
"After deploying a release that encrypts more"). Until it has run they are readable in the database, and they stay
readable in backups taken before it ran until those backups expire (30 days).

| What | Where | Encrypted with `ENCRYPTION_KEY` |
|---|---|---|
| Legal name, city, state, phone, confirmed email addresses, optional matching details | `customers`, `people_search_profiles` | yes |
| The signed authorization: name, time, version, IP address and browser | `customers.authorization` | yes (time and version are readable) |
| Letters and replies: sender, recipient, subject, text | `messages` | yes |
| A copy of each reply as it arrived (headers and body, read as UTF-8 text: a message in another encoding may not be exact to the byte) | file store, `raw/<profile>/` | yes |
| "Needs you" cards: title, text, the answer | `tasks` | yes |
| The activity feed: each line and the data kept with it | `events` | yes (the kind of event and its time are readable) |
| Every update written to them: subject and text | `customer_updates` | yes (its kind, its day, and the refs and times of what it told are readable) |
| Their time zone, as the app reported it | `customers` | no |
| How far each login has read What's new, for each person it manages | `news_reads` | no (ids and one time) |
| Which questions they put away, and until when | `ask_dismissals` | no: the kind of question is readable, what it was about is a keyed hash or an id |
| Which of the person's listings each search showed that day, and what it was judged to be. A listing that is deleted or said to be somebody else's takes its rows with it | `people_search_sightings` | no (ids, a verdict and a time) |
| Web form runs: notes, the final address, the screenshot | `form_runs`, file store | yes (outcome, model and timing are readable) |
| Listings that are the person's, opt-out runs and their screenshots | `people_search_*`, file store | yes |
| The record of every people-search search: the name and place searched, start and end time, the web address it started and ended on, the page title, what the page said, the browser used, the sha256 of the screenshot. And of every look at a listing's own page after an opt-out: when, the address, the verdict, the line that decided it, the screenshot and its sha256 | `people_search_attempts` | yes (which site, the outcome and the time are readable) |
| Plans that access codes gave: which plan, from when until when | `access_grants` | no. With it a keyed hash of the code and the sign-in address, which cannot be read back. |
| The case behind the search: the facts Sepia works with (given by the person, or shown on a listing), where each came from and which verdict used it | `case_facts`, `case_fact_links` | yes. Readable: the kind of fact (a city, a relative), whether it is given, proven, a lead or rejected, and the times. A keyed hash of the value recognises it again; it cannot be read back. |
| What was tried in the case: each goal and job with its reason, limits, result and the record that proves it, and each time something was or may have been sent in the person's name | `case_intents`, `case_submissions` | the lead's own words and what a job reported: yes. Readable: which site, the kind of work, fixed words for reason and outcome, ids, times and cost. |
| The request list: which broker, which state, dates | `requests` | no (no personal content) |
| The Sepia mailbox address | `customers.mailbox` | no. New mailboxes get a random address with no name in it. Mailboxes made before that keep theirs. |
| Sign-in email, and name and picture from Google sign-in | `user` (Better Auth) | no: sign-in looks the address up |
| Google sign-in tokens | `account` | yes (with `BETTER_AUTH_SECRET`) |

Not stored at all: identity documents, passwords, the full IP address or the browser's own string of a sign-in. A
sign-in session keeps a device label ("Chrome on Mac") and the network part of the address, so a person can
recognise their own devices; they go when the session ends or the account is deleted.

## Deleted on a schedule

The retention job runs every day at 07:20 UTC (`pnpm --filter @sepia/api ops retention` runs it by hand).

| What | Kept for | Then |
|---|---|---|
| A listing the person said is **not them** (it describes a stranger): name, age, places, relatives, phones, address of the page, screenshot | At once, when the person says so. The daily run also empties any that an older release left, 7 days after the answer (`RETENTION_REJECTED_LISTING_DAYS`) | Emptied. Only a keyed hash of the page address, and digests of its phones and relatives that cannot be read back, stay, so a later scan recognises the page and does not ask again. In the record of that site's searches, the title and the line quoted from pages that listed people are emptied too, with the picture when the search ended on that listing's own page, and every look at the page is deleted. The picture of the site's results page can still show the listing until its own 30 days are over (below). A later scan stores no listing for it, but the record of that search can quote the page again, for as long as the next row says. |
| A listing that is **possibly** the person, never answered and not found again by a scan | 35 days after it was last seen (checked daily) | Deleted with its screenshot. Its question is closed and keeps none of its text. |
| A listing the person's own details **rule out** (another age, say) | Until the next scan of that site, 35 days after it was last seen at most | Not shown or counted from the moment the detail is saved. Kept so that correcting a mistyped detail brings it back. Then deleted, as above. |
| Screenshots of search **results pages** (they show everyone with a similar name) | Until the next scan of that site has its own, 30 days at most (`RETENTION_RESULTS_SCREENSHOT_DAYS`). One scan can have several: each name searched and each second try | Deleted, and with it the title and the line quoted from a page that listed people (they can be about somebody else with the name). When the search ended on one person's own page, its address is cut to the site's. The same 30 days hold for the look at a listing's own page, unless the page was gone: that picture shows nobody and is the proof, so it stays. The rest of the record stays: the outcome, the addresses, what a page said when it listed nobody, and the sha256, with which a copy the person saved can still be checked. |
| **Result pages of search engines** (`WEB_SEARCH`; they name strangers): their text and picture, and people a site or an engine showed who did not fit, kept only so that a fact found later in the round can be checked against them | until the round ends, some hours | Emptied. That an engine was asked, the query, the time and the outcome stay. |
| What a search engine showed about one listing that may be the person's: its title, text, address and a picture of that result alone | with the listing, 30 days at most | Emptied like the text of a listing's page. The sha256 stays. |
| In the case: words quoted from a listing's page, the lead's own words and what a job reported | 30 days after the quote was read or the job ended (`RETENTION_RESULTS_SCREENSHOT_DAYS`) | Emptied. The fact, its source, the job and its outcome stay. |
| The text of a listing's page, kept to check a finding (`people_search_attempts`) | 30 days, or until the person says the listing is not them | Emptied. The sha256 of the text stays. |
| Facts that only one listing showed | until that listing is answered "not me", or is deleted | Deleted, with the words quoted for them. Jobs about the listing that had not started are called off. A fact another listing shows too stays, as a lead. |
| A fact the person said is not theirs | at once | Its value and sources are deleted. A keyed hash stays, so it is not taken up again. |
| Choices of the lead that were only written down to compare (`INVESTIGATOR=shadow`) | 30 days | Deleted. |
| An older screenshot of the person's own listing | until the next scan takes a new one | Replaced: one screenshot per listing. |
| Amazon's original of an inbound email (SES writes it to its own bucket before the API sees it) | until the API has handled the message, usually seconds | Deleted by the API. Mail for a deleted account or for an address nobody has is deleted the same way and never stored. |
| The same, when the API was down as the message arrived | until the API is back: every 10 minutes it collects what Amazon stopped trying to deliver (older than 90 minutes) and stores it under its own key | Deleted by the API. Such a message reaches the customer as mail that could not be verified, unless `INBOUND_TRUST_STORED_VERDICTS` is on. |
| The same, when the message cannot be read or handled at all | 7 days (`inbound_retention_days`) | Deleted by the bucket rule. |
| A sign-in link that was not used | 15 minutes, then removed by the next daily run | The row held the email address and a hash of the link. |
| A sign-in session | until sign-out or expiry (7 days without use) | Removed. |
| The push notification address of a phone (an Expo token, with the profile and the sign-in that registered it) | until that sign-in signs out, someone else signs in on the phone, Expo reports the app gone, or the account is deleted | Removed. A session that only ran out does not remove it: cards that need an answer often come weeks after the app was last opened, and the notification says nothing but "Sepia needs you". |
| A turn held back by the hold switch (a profile id and what woke the agent, no content) | until the hold is cleared | Queued again and removed. |
| Finished background jobs (they hold a profile id and what woke the agent, no content) | one week when they completed, two when they failed (pg-boss defaults) | Removed by the job queue. |

## What deletion cannot reach at once

| What | Kept for | Why |
|---|---|---|
| Nightly database backups | 30 days (`backup_retention_days`) | A backup is one encrypted file and is not edited. Deleted data leaves the backups when they expire. If a backup is restored, deletions made after it are redone (`ops redo-deletions`, docs/deploy.md), for people with and without a Sepia mailbox. This needs the list of deletions from the database being replaced: if that database is lost, they cannot be redone. |
| The tombstone of a deleted mailbox | 365 days | A keyed hash, never the address. It lets the API drop late broker mail for that address and never hand the address to someone else. |
| A keyed hash of the deleted profile's id | 365 days, in the deletion log | It cannot be turned back into the id. It is how a restored backup is cleaned of that person again, mailbox or not. Deletions made before this was added left only the mailbox tombstone. |
| The deletion log | no limit | One row per deletion: time, kind and row counts. No name or address, and no id (the keyed hash above is emptied after 365 days). |
| The admin log: which employee opened which customer or saw an address, when and why (docs/admin.md) | no limit | The customer is a number that leads nowhere once the account is deleted. No name, address or id. The employee's address and the reason they typed are encrypted; employees are told not to type names. |
| The broker playbook: what is known about each company, how requests to it ended, and every change (`playbook_*`, [playbook.md](playbook.md)) | no limit | About companies only. A row that came from a case has a keyed hash in place of the customer, made for that one company, so that one customer counts once. It cannot be read back, and it is emptied when the account is deleted (a household's with its last member). Which approach an open request goes by is deleted with the account. An address that only one customer's case has brought is a keyed hash, deleted with the account or after 180 days. How a request ended has the law it was made under, the day and the number of days, and no reference. What staff typed as a reason, and who, is encrypted. The steps of a form (`playbook_recipes`) name which kind of value goes into which field, never the value. |
| The latest check of each people-search site, with one picture of its public page (docs/admin.md) | until the next check replaces it | About the site only. No customer's data goes into a check. |
| That a person used an access code: a keyed hash of the code and their sign-in address, with the plan and its dates | until the code can no longer be used (its last day, or when the operator disables it), then deleted by the next daily run | So a code works once per person, also after deleting the account and signing up again. The account's id is removed from it at once. |
| Container logs | 5 files of 10 MB per container | Ids, counts and outcomes only. No names, addresses or message text. |
| What brokers, the mail provider, the model provider and the app stores hold | their own periods | Outside Sepia's systems. Requests to model providers ask for no data collection and zero retention (`OPENROUTER_ZDR`, docs/CONVENTIONS.md). |

## Not limited yet

- A listing that is **likely** the person ("Found you") and never answered stays, with its details and screenshot, until
  they answer or delete the account.
- The marketing waitlist keeps an email address until the person signs up or asks to be removed.
