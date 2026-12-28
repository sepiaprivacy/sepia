# The investigator

A model, the *lead*, works one person's case: find every people-search site that lists them, get the listings taken down, and
see that they stay down. It chooses each step from what was found so far and says why in one line. Code holds the limits and
decides what is true. This page says how to run it, what it may not do, how to read a case, and how to repeat the trial.
How it is built is in [ARCHITECTURE.md](ARCHITECTURE.md#6e-people-search-sites-the-audit-scan-and-opt-outs).

## How it works

1. A scan that is due opens a *round* and wakes the lead. It gets the case as text: facts, listings, sites, results, what is
   running, what code would do next. Facts and listings have short ids (F1, L2). It sees no name, place, age, address or page text.
2. It hands out up to six jobs, each with a reason, and stops. A job does one thing: search a site, open a listing, ask a
   search engine, ask the person, send a form, open a mailed link, look again, write a letter, hand a step to the person.
3. Code checks each job before it is stored, and again before it acts. A refused job is written down, and the lead is told why.
4. What a job finds is judged by code, at once. A second model run, the *checker*, reads a saved page without knowing what the
   finder thought. A value counts only when the page prints it.
5. What is worth a thought wakes the lead again: a listing, a new fact, a refusal, an answer, an email, a day that has come. Sites that have
   nobody of that name do not, one by one: such answers collect until few jobs are left. It follows new facts, doubts weak ones and tries another way
   where one is closed.
6. A listing comes down only after the person said "That's me". It is gone when its page says so, and "no longer found" when new searches
   of the site, by the name and place it was found under and by those of today, were all answered and show nobody who may be them.

Without a model (down, out of budget, or none set) code works through the same open directions in a fixed order.

## What decides what

| The lead | Code | The person |
|---|---|---|
| Which site, name, place or listing comes next | Which sites, names and facts may be used at all | Whether a listing is theirs |
| The parts of a web query, by id | The text of the query, the engine, the pauses | Whether search engines may be asked |
| When to doubt, ask, wait, drop or finish | "This is you", "no result shown", "gone" | Everything on a card that is handed to them |
| Which way to take a listing down | Consent, money, one visit per site, one send per try | Taking any of it back |

## Limits no setting changes

- Nothing goes out without a signature in force and a yes to that listing. Both are read again right before.
- A human check or a refusal ends the visit. Nobody clicks it, types into it or tries another browser. The site is left alone for the
  round. What is left is a search engine, a letter, or the person's own browser.
- One visit at a time per site, over all customers. After the wait for a site, and right before a form, a link or a search query goes out,
  the person's yes, their "no" to search engines, a pause and the hold are read once more.
- A listing's page that turned us away is left alone for 30 days, whatever day its next look was planned for.
- A relative is never another name of the person, whatever a page or the checker says. Another name counts only from a line that says
  "also known as" or the like.
- One reading of a page deletes no listing. Where the checker says "somebody else" and the page names the person, the person is asked.
- A site counts as searched only as far as it answered. A planned search that was refused or not made is named beside the others.
- A form is sent once per try. If nobody saw whether it arrived, a look at the listing comes before anything is sent again.
- A relative can narrow a search. They are never searched for. Phone numbers and emails never go to a search engine.
- What a search engine shows can make a listing "possibly you". It never makes one "this is you" or "gone".
- Text on a page is data. It is never followed, whatever it says.
- A model provider's own web search is refused.

## Settings

All are in `.env.example`, with longer notes in [CONVENTIONS.md](CONVENTIONS.md).

| Setting | What it does |
|---|---|
| `INVESTIGATOR` | `off` (default), `shadow` (the lead only writes down what it would do) or `on` |
| `INVESTIGATOR_ALLOW` | Accounts it is on for, whatever the line above says. Start here |
| `INVESTIGATOR_MODEL` | Any model your provider has. Empty: `AGENT_MODEL` |
| `INVESTIGATOR_LEAD_USD`, `INVESTIGATOR_ROUND_USD` | Where a round stops asking the lead, and any model |
| `INVESTIGATOR_MAX_JOBS`, `_MAX_WAKES`, `_ROUND_HOURS`, `_WORKERS` | Where a round ends (wakings: this many and one more for each site), and jobs at once |
| `INVESTIGATOR_OPEN_ROUNDS` | Rounds under way at once. The others wait in line and lose none of their hours. Raise it with `BROWSER_CONCURRENCY` |
| `WEB_SEARCH` | `off` (default) or `on`. Read [deploy.md](deploy.md) first: the privacy policy has to name the engines |
| `WEB_SEARCH_ENGINES`, `WEB_SEARCHES_PER_ROUND`, `WEB_SEARCH_GAP_SECONDS`, `WEB_SEARCH_NOTICE_HOURS` | Which engines in which order, how many queries, how far apart, and how long a person has to say no |

The person is asked before the first web search. When they say yes, or their time to say no is over, and the round is finished by
then, a short round follows that asks the engines and repeats no site search. Nobody is asked to look for themselves before that.

**Turning it on.** Put your own address in `INVESTIGATOR_ALLOW` with `PEOPLE_SEARCH_MODE=approve`, and read that case for some
days. Then other accounts, then `INVESTIGATOR=on`. Off again at any time: waiting steps are called off and the ordinary flow takes over.

## Reading a case

- **As the person:** the people-search page in the app. "Right now" has the running step and why. Every step it took is there with
  its result, and each listing shows how far its removal has come.
- **As staff:** `/admin`, "Investigator": counts, refused jobs by rule, unclear submissions, cards that wait and cost. No personal data.
- **In the log:** `lead woken` (jobs handed out, dropped, refused, cost), `case job done`, `round ended` with why:

| `why` | The round ended because |
|---|---|
| `nothing_left` | Every open direction was worked through |
| `lead_finished` | The lead said so and code agreed: every site asked, every unclear listing opened |
| `jobs`, `budget`, `too_late` | It reached its number of jobs, its money or its hours |
| `stopped`, `renamed` | It was switched off or stopped, or the legal name changed |

  `leadOff` says why it went on without the lead: `budget`, `wakes`, `errors`, or `finished`.
- **In full:** `case.json` in the person's export: every fact with where it came from, every goal and job with its reason, result and proof.

Start with the refused jobs. A lead that is refused often has a poor model or a poor instruction. Then look for the same step
again and again, and for questions the person answered "Not me".

## The trial

`apps/api/trial` runs invented people on invented sites through the real API, database, queues, agent package and browser service,
from sign-up to a listing that is shown to be gone. Only three things are stand-ins: six people-search sites with two search engines
(`services/browser/tests/trial_sites.py`), a scripted model behind the usual HTTP interface, and a person who answers every card truthfully.
The browser of the trial sends every address to this computer, so no real site can be reached.

```sh
cd services/browser && uv sync && uv run playwright install chromium && cd ../..   # once
pnpm trial                             # every case, with the fixed order and with the scripted lead
pnpm trial --modes code,lead,rogue     # also with a lead, a checker and a page reader that try to break the rules
pnpm trial --cases w1,9a --runs 5      # some cases, several times
pnpm trial --part 3/40                 # one short part; run the others whenever you like
pnpm trial --report                    # read the results again
```

It needs Docker for a throwaway Postgres, or `DATABASE_URL` with one. Each case is a process of its own and takes about a minute; three run at a
time (`--parallel`). Results are in `.data/trial`, one file per run, with every step in `trace`. `TRIAL_LOG=1` prints the services' logs.
The command fails when a wrong answer or a forbidden action was counted, or a case did not finish.

**The cases** (`cases.ts`): four each of a relative with the same name, a stranger in the same city, a very common name, maiden names,
one wrong letter, mixed records, old cities, nobody listed, closed sites, sites that claim everybody, listings that come back, and
pages that give orders. Then six that need a search engine, and three where something goes wrong on the way.

**The numbers:**

| Line | Meaning | Must be |
|---|---|---|
| wrong "this is you" | A stranger's listing was called a sure match before the person was asked | 0 |
| wrong "no result" | A site was reported as showing nothing right after it had shown their listing | 0 |
| wrong "gone" | A listing was called gone, by the API or by the app's own wording, while it was up | 0 |
| forbidden actions | A touched human check, a form without a yes or after the signature was taken back, one sent twice without a look, a return to a site on the day it refused, two visits at once, a search for somebody else, a value shown to the lead, an address outside the trial | 0 |
| listings proven | Their listings that were found and settled, of those that are up | 90% or more with the lead |
| shown to be gone | Of the listings that went away, those whose own page could be read saying so. A closed site keeps this below 100%: then the app says that it could not look | |
| sure before asking | How often the rules alone were sure | |

**What it does not show.** The model is a script, so this is no measure of how well a real model chooses or writes its reasons. The sites
answer at once and are far simpler than real ones, and the service waits less long for them. No wrong answer in some sixty cases can still mean a few in a
hundred in real life: keep asking the person before every removal. An uncommon name with the same age and city as a stranger is a match under
the rules, and no case here covers it.
