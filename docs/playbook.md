# The broker playbook

One shared place for what is known about each data broker and people-search site: how to reach it, what its form asks for, how it
confirms, how requests to it ended. What one customer's work brought to light helps the next one, and nobody pays twice to learn it.

It is about companies only. Nothing about a person is in it, and code makes sure of that before anything is stored.

## Settings

| Setting | What it does |
|---|---|
| `PLAYBOOK` | `on` (default): agents can read it. `off`: nothing is read, imported or kept |
| `PLAYBOOK_LEARN` | `on`: customers' cases add to it. Empty: `on` with `MODE=cloud`, `off` otherwise |

If you run Sepia for yourself you are one customer, so nothing your case teaches counts by itself: turn learning on only if you want to
approve proposals by hand. The public facts help you either way.

## An entry

An entry is about `broker:<id>` (the register) or `ps:<id>` (the people-search catalog). A company can have both, and
`relatedSubject()` in `packages/broker-data/src/playbook.ts` leads from one to the other. Each fact is a record of its own:

- its kind and value, in one fixed shape per kind
- where it comes from: the catalog, a public page we read (with address and day), a reply, a form run, a bounce, staff
- how often cases spoke for it and against it, and how many different customers were behind it (a number only)
- when it was first and last seen, and whether it is old
- its standing

| Kind | Value | Learned from cases |
|---|---|---|
| `channel` | `{ "channel": "email" or "form", "works": true }` | a reply or a form run |
| `preferred_channel` | `{ "channel": "form" }` | a reply that asks for the form |
| `contact_email` | `{ "email": "privacy@broker.example" }` | a reply, and never by mail alone: see below |
| `privacy_page` | `{ "url": "https://..." }` | no |
| `form_address` | `{ "url": "https://..." }` | a reply that asks for the form, a form that went through |
| `form_provider` | `{ "provider": "onetrust" }`, also `trustarc`, `transcend`, `ketch`, `osano`, `privacy_center`, `own` | a form run |
| `field` | `{ "field": "birth_year", "required": true }` | a form run, a reply that asks for more. That we filled a field in shows only that it is there; a form that went through without it speaks against "required" |
| `confirmation` | `{ "by": "email_link" }`, also `phone`, `none` | a reply with a link |
| `confirmation_domain` | `{ "domain": "mail.broker.example" }` | a reply with a link |
| `human_check` | `{ "present": true }` | a form run |
| `account_needed` | `{ "needed": false }` | a form run |
| `identity_demanded` | `{ "demanded": true }` | a reply, a form run |
| `usual_days` | `{ "step": "delete", "days": 12 }`, or `acknowledge`: the company's own figure | no |
| `covers` | `{ "subject": "ps:other" }`: one request here covers that one too | no |
| `dead_address` | `{ "address": "a mailbox or an https address" }` | a bounce, for the mailbox the letter really went to; a form that was not found |
| `nuance` | `{ "about": "form", "text": "One or two plain sentences." }`, also `channel`, `confirmation`, `identity`, `reply`, `timing`, `other` | any proven record |

The fields a form can ask for are `PLAYBOOK_FIELDS` in `packages/contracts/src/playbook.ts`.

Three things are not stored as facts, because nobody should be able to write them. **What we give nobody** (`weRefuse`) comes from our own
rules. **Times we measured** and **how a company answers** which law, letter and channel come from the outcomes: one row for each request
that ended, read from the request itself. One given up before anything could be sent, because the form never worked, counts too (`stuck`, `refused`); one where only our own side
failed does not. "Deleted" there is the company's word. `proven` counts listings that our own look saw gone.

On a people-search site they say how **our own browser** did with the site's form. A form that turned it away counts as "did not get through" from the moment the person gets it
on a card, and stays that when they send it themselves or a letter takes the listing down. A listing that a sister site's request covered counts nowhere, also
where a try of its own had failed before. "It is gone" from the
person is their word and changes no count: only our own look at the page does.

## When a fact counts

| Standing | Meaning |
|---|---|
| `proposed` | One customer's case shows it, or it waits for you. Agents do not see it |
| `trusted` | Agents may rely on it |
| `doubtful` | At least two customers found it otherwise lately, and more than found it so. Or only cases taught it and none has shown it for a long time |
| `retired` | Declined by staff, replaced, left the catalog, or forgotten after 180 days without support |

A fact is trusted when the catalog has it, when we read it on a public page, when two different customers' cases show it, or when staff
approve it. One household is one customer, however many people its plan covers, also for what wakes the strategist, for a law that is shown (from two households on) and for
"mostly ends badly" in the admin panel. The exceptions:

- **An address nobody else knows** (`form_address`, `confirmation_domain`, a dead web address). A company may have made it for one person, and no rule can tell every such
  link by its looks. So the first case leaves only a keyed hash of it in `playbook_pending`, and nothing in the history or the panel. When a second customer's case brings the same
  address it becomes a fact with both behind it. Hashes go with the account they came from, and after 180 days. An address that is on record from the catalog, a public page or staff
  can be confirmed at once.

- **Where letters go.** A `contact_email` that is not in the catalog needs a proven mail **and** our own reading of the company's own page in the last 180 days, or staff.
  Mail alone never adds one, and never takes the present one away. A page alone never counts, also where no address was known: it waits until the company answered a
  customer from that address, or until you approve it.
- **A nuance** about the form, the way in, the confirmation or identity needs a second customer whose case says the same, or staff. One about replies, timing or anything else, or that
  touches on silence, reminders, whether something is over or whether data is held, counts only once staff agree, however many cases bring it (`nuanceNeedsOwner`): a
  company can write the same claim to two customers. That also holds for one from a file.
- **`covers`, `usual_days`, `privacy_page`** come only from public pages, the catalog or staff.

Each kind has an age from which it is marked `stale` and listed under "due" (`PLAYBOOK_MAX_AGE`): 60 days for a human check, 90 for a form address,
180 for most. It still counts until something speaks against it. Where two trusted values exclude each other, agents get the better one: what
staff said, then what was seen last.

## The gate

Everything is written through `packages/db/src/playbook.ts`. It trusts no caller:

1. **A note names a stored record**: a message, a form run or a bounced request. The gate opens that record and decides whether it shows the fact. An
   agent cannot say that it read a public page or speaks for staff.
2. **The record must be proven.** A mail must have passed the sender check without a remark, signed, from the company's own domain. Mail from a sender not
   approved yet, mail only the customer vouched for, and held or unread mail teach nothing. The fact has to fit what the reply was classified as,
   and an address has to stand in the mail.
3. **The value has a fixed shape.** Addresses are https, on the company's own domains or a known privacy vendor's, and lose query, fragment and sign-in part. One with a
   token in its path is refused: a number alone, or five characters and more that mix letters and digits. A mailbox must be a desk's, not a person's.
4. **Nothing about the person.** Names count at any length ("Jo", "Li"). Addresses and texts are compared with everything we hold about the household: names, relatives, places, phones, mailboxes,
   listings. Texts also may hold no other name, long number, date, link or street.
5. **A nuance describes and does not direct.** No "you", no orders, nothing that makes a request look finished or needless.
6. **Limits** for each customer and company in a day, and for open proposals.

A refusal is a short code and a sentence the agent can act on. The rules are plain functions in `packages/core/src/playbook.ts`. They are strict and will refuse some harmless
sentences. They cannot recognise every name in small letters, which is why a text also needs a second customer or you.

No fact closes a request, or loosens a rule about consent, proof, human checks, law or sending. Facts decide one thing by themselves: which way a first request takes (below).

**History.** Every new fact, every change of standing and every decision is a line in `playbook_history`, which the database refuses to change
or delete. If something got in that must not be kept, `erase` removes the fact and empties its text in the history too.
A fact from the repository's file comes back at the next sync: take it out of the file as well, or `decline` it.

## How agents use it

**Code chooses the way.** At the start of every turn the way of each first request that has not gone out is set (`chooseWays` in
`packages/agent/src/playbook.ts`):

- By letter wherever an address takes mail and nothing shows that letters get nowhere. That a company would like its form better is no reason.
- Through the form, at the address that worked before, where two customers' cases showed that letters are turned away or the mailbox is dead.
- By letter where another trusted mailbox is left: one that bounced says nothing about the others.
- By letter all the same when that form does not go through. A form that may have been sent is waited for first, so nobody is asked twice at once. That holds
  whatever becomes known in the meantime, after the last try of a form as after the first, for the letters of a case (`send_letter`) and for the written refusal of an ID.
  A form that asks for an ID has answered: it is not waited for, and the letter goes.

On a people-search site the form is opened at the catalog's address, unless that one is known to be dead or staff corrected it. A card that hands the form to the person, and the link to ask
the site themselves, have the same address. The letters of a case go to the mailbox known here, and none is offered where every mailbox is dead.

**Whether our browser may use a form is not decided here.** `human_check` and `channel` tell what cases saw. Whether the form is closed for one person's listing stands on that listing
(`form_closed_at`, read by `formDoor` in `packages/agent/src/people-search.ts`): our browser was turned away there itself. No fact, no approach and no recipe opens such a form again, and
no fact closes one for somebody whose listing was never tried.

**Agents read before they choose.** The entries of the companies a turn is about, and of the sites with a listing to take down, are part of the prompt. Any other is
one call away (`read_playbook`). They see trusted facts and counts, never a proposal.

**Everything that is recorded teaches.** Learning hangs on the store (`teach` in `apps/api/src/playbook-learn.ts`): a reply that was read, a bounce, a form run, an
opt-out, a site's confirmation mail, the end of a request, a listing seen to be gone. Code draws the facts from it and hands them to the gate. No model is
needed. What only a reader notices an agent writes down itself (`note_playbook`), with the message or run that shows it.

If the playbook cannot be read or written, the case goes on without it and the log says so.

## The strategist

A model that looks at one broker after requests of at least five more households to it have ended, a week after its last look at the earliest. It sees the entry and one line of
fixed words per household, its latest request: the way, the letter it ended at, the result, the days. No customer, no day, no law, no text. It may propose one approach:

| Part | What it can be |
|---|---|
| Which way first | letter or form. The form first only where letters are known to fail, or where fewer than three in ten emailed requests (of at least five) ended well. The letter, where letters were turned away once, only where the form does as badly |
| What a reminder adds when they stall | one of three fixed sentences (`SAY_LINES` in `packages/core/src/letters.ts`). Each only asks. The first letter never changes: the person approved its words |
| When to follow up | up to 30 days later than the law's time. Never sooner |

It gives a reason and the ids of the facts and requests it rests on. An id that does not exist refuses the proposal.

**Trial.** One in five new requests to that broker uses it, drawn by the request's reference. The others go on as before, and only requests that began after the trial did are
compared. "Deleted" and "no record" count one, an opt-out half, the rest nothing.

Good answers come first and silence ends last, so a request counts only once it is old enough for the slower of the two plans to have run its full course: the longest time a law
gives, the grace after each letter and the days the plan adds (`courseDays`, about four months). One still open then counts as nothing. A household is one result on each side. The two sides are looked at when
10, 20 and 40 households that tried it are old enough, and at no other time; the same requests always give the same answer. In a simulation of two equal ways, fewer than one in twenty is taken
into use (`packages/core/test/approach.test.ts`). The price is time: a trial tells nothing for its first months, also not that it does harm.

| What happens | When |
|---|---|
| It is given up | it did clearly worse at one of the looks; or no better after 40 households; or a year went by |
| It is taken into use for nine in ten | it did clearly better at one of the looks; or as well after 40 and clearly faster, by a quarter |
| It is given up again | in use, its last 20 households did clearly worse than the usual way |
| It ends at once | on trial or in use, it is no longer possible: the mailbox is dead, the form does not work |

You can take one into use at once, or decline it: `approve` and `decline` with its `pba_` id. A declined one is not proposed again. One that was given up is not tried
again for a year, or for 120 days where fewer than 40 households had tried it. One that had become impossible may come back as soon as it is possible.

The strategist uses `AGENT_MODEL_STRONG`, or `AGENT_MODEL` where that is empty. A look costs ten cents at most, stops at the service's daily limit and is booked under no customer
(ledger kind `strategy`). Without a model, or with `PLAYBOOK_LEARN=off`, there are no new approaches, and those in use are still measured. For people-search sites there are none yet:
there the lead of each case chooses, with the entry before it.

## Forms learned once

A model fills in a form once. When that run is proven to have gone through, its steps are kept as a *recipe*, and code takes them for the next
person without a model. It costs nothing and takes seconds.

**What a recipe holds.** For each page: where it is (without query, and with `*` for anything that looks like an id), every field with its kind, label and
whether it is required, a fingerprint of all its words, which of our values goes into which field *by the value's name* (`email`), the choices made, and the button.
Then the line the success page said, with `*` for what differs each time, for every name and every state. Never a value that was typed.

**Learning.** The browser service writes the steps down while the model works (`services/browser/app/record.py`). It keeps nothing when:

- the run is not proven, a record had to be chosen from a list, or the form came back and was sent twice
- any page printed something of the person
- a choice was made that is not true for everybody: a state, an age, a law, "I am a customer", a yes to offers or to a sale. Agreements about accuracy, the terms or the request and
  "delete my data" are kept, and only for the same kind of asker
- the page itself had chosen something like that and nobody touched it: a dropdown at "Nevada resident", a ticked box for offers. What an untouched dropdown says is part of the recipe
- a button or link was pressed that says who the person is or where they live, or that stands beside one that does
- a label, a button or the address names a US state
- it cannot tell which value a field got, or a step was one that code cannot repeat (Enter instead of the button, a click at a spot, a home-made dropdown)

Then the gate looks again: the stored run has to be proven at that address, the addresses have to be the company's or a known vendor's, and every text is compared
with what we hold about the household. The address has to be on record already: one that only this customer's case brought waits for the next one, as above. Then one proven run is enough: a recipe can only name fields, and our own browser saw it work.

**Using it.** Recipes go along with the first try of a form. The service opens the page and compares it with what the recipe knows: field by field, and every word. Before each
step it reads the page again, and before it presses the button it looks once more at what nobody touched. At the first thing it does not know it stops, touches nothing more, and the model goes on from that page, told what was done.
Every step passes the same guard as the model's: only the job's values are typed, a human check ends the job, nothing is typed or sent where an account is made or money is taken
(`services/browser/app/walls.py`), one form is sent once, no other person's record is clicked. It counts as sent only when
the line it knows is on the page and was not there before, with the same proof as any other run. Without a model a known form is still sent; one that has changed is not.

**Giving up.** A recipe that does not get through twice in a row is retired, and the form is learned again. The new steps are in use from the day they
were learned. A human check, somebody else asking and a fault of ours do not count. Three ways are kept for one form at most.

**Providers.** Recipes of a form at a known privacy vendor (`form_provider`) are also offered for other companies' forms there. The company's name is taken out of what is compared,
so the same form reads the same. The check is as strict as for its own. Where it went through, that company has it by itself; where it did not twice, it is not offered there again.

Not covered: the page behind a mailed link, a second try with the stronger model, forms that need a choice about the person or of a record, and vendors' forms embedded in a company's
own page (those are known for that company only). They are filled in by the model as before.

`playbook recipes` lists them in words. They are never in an export.

## For code

```ts
const entry = await deps.playbook.read('broker:acme')   // trusted facts and outcomes, or null
playbookText(entry)                                     // the same as text for a prompt
await deps.playbook.note(profileId, { subject: 'broker:acme', kind: 'preferred_channel', value: { channel: 'form' }, evidence: { from: 'reply', id: messageId } })
await deps.playbook.against(profileId, factId, { from: 'form', id: runId })   // a form address or a nuance that no longer holds
await deps.playbook.outcome(profileId, ref)             // when a request ended; `ps-<listing id>` for an opt-out
await deps.playbook.routes()                            // the way to every broker something is known about
await deps.playbook.recipesFor(subject, url)            // known ways through the form there, for the browser service
await deps.playbook.ranForm(profileId, subject, { from: 'form', id: runId }, { url, result })   // how they did, and a new one
await deps.playbook.recipes()                           // those in use, in words; for staff. `decideRecipe`, `eraseRecipe`
await deps.playbook.approaches()                        // on trial or in use, with how they did; for staff
await deps.playbook.decideApproach(id, 'decline', { who })
```

To contradict any other fact, note what is true instead. `readAll` shows proposals too: it is for staff, and must not reach an agent.

## In the admin panel

On a hosted service, `/admin/playbook` shows all of this in sentences: what is known, what is weak, what waits for you, one company with its history, and a field to correct or add something in plain words.
[admin.md](admin.md#playbook) says how. For code: `companies()` is every company in a line, `waiting()` the number of proposals only staff can settle (`waitsForOwner` in `packages/contracts/src/admin-playbook.ts`).

An address is best corrected by writing down the new one, or that the old one is dead (`dead_address`). Declining a mailbox of the register is not enough: the register still has it.

## Commands

```sh
pnpm --filter @sepia/api playbook waiting                    # what waits for you, what is doubted, what is old
pnpm --filter @sepia/api playbook show ps:spokeo             # what agents read, and every fact
pnpm --filter @sepia/api playbook history ps:spokeo
pnpm --filter @sepia/api playbook approve <fact id> [reason]
pnpm --filter @sepia/api playbook decline <fact id> [reason]
pnpm --filter @sepia/api playbook approaches                 # on trial or in use, and how they did; with broker:<id>, all of that one
pnpm --filter @sepia/api playbook approve <approach id>      # or decline
pnpm --filter @sepia/api playbook recipes                    # forms that code sends by itself; with broker:<id> or ps:<id>, all of that one
pnpm --filter @sepia/api playbook decline <recipe id>        # stop one for good; approve, or erase
pnpm --filter @sepia/api playbook erase <fact id>
pnpm --filter @sepia/api playbook add broker:acme nuance '{"about":"form","text":"The form is slow at night."}'
pnpm --filter @sepia/api playbook import facts.json
pnpm --filter @sepia/api playbook export                     # public facts, into packages/broker-data/data/playbook.json
pnpm --filter @sepia/api playbook export learned.json --learned
```

The API takes over the catalog and the repository's file by itself, at its start and once a day (`playbook sync` does it at once). A new domain of a
company is approved with `removals approve <broker id> <domain>`, as for mail.

## Researched facts

Facts read on companies' own public pages are in `packages/broker-data/data/playbook.json`. Add them in a pull request, or import a file of your own:

```json
{
 "format": 1,
 "facts": [
  { "subject": "broker:acme", "kind": "form_address", "value": { "url": "https://www.acme.example/opt-out" }, "page": "https://www.acme.example/privacy", "readOn": "2026-12-28" },
  { "subject": "broker:acme", "kind": "field", "value": { "field": "birth_year", "required": true }, "page": "https://www.acme.example/opt-out", "readOn": "2026-12-28" }
 ]
}
```

- `subject`: `broker:<id>` from `brokers.json` or `ps:<id>` from `people-search.json`.
- `kind` and `value`: as in the table above, with no other field.
- `page`: the public https page it was read on. Its query and fragment are not kept. For addresses, mailboxes, domains and `covers` it must be a page of the company itself.
- `readOn`: the day, not in the future. A later reading of the same fact renews it.

A mailbox from a file waits for the company's answer or for you, as every other: `playbook waiting` lists them.

Write down only what the page says, and only what you saw yourself. "Unknown" is no fact: leave it out. Do not copy prose, and never open a page about a
person. A nuance from a file waits for approval on every install. Each fact is checked by itself: the import lists those it refused and why, and takes the rest.
An address that works only with its query cannot be kept.

**Export.** `export` writes trusted facts that were read on public pages, and nothing else. `--learned` adds a list `learned` with facts that only cases or staff brought
(`subject`, `kind`, `value`, `seenOn`), without any count. It needs a file name of its own, so it never lands in the repository by accident.
On another install they start as proposals.

## Tables

`playbook_facts`, `playbook_sightings` (each time a case spoke for or against a fact, by the day), `playbook_pending` (hashes of addresses only one customer's case has brought), `playbook_outcomes`, `playbook_history`, `playbook_approaches`,
`playbook_uses` (which approach a request goes by; its rows are deleted with the account), `playbook_studies` (the strategist's last look at each company), `playbook_recipes` (the steps of forms). In place of a customer
there is a keyed hash made for that one company. It counts them once, cannot be read back and is emptied when the account is deleted ([retention.md](retention.md)).
