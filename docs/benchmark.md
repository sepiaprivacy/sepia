# The benchmark on real sites

The trial ([investigator.md](investigator.md#the-trial)) shows that the rules hold, on invented sites. This shows how many real ones can be read today. It asks the
real people-search sites and search engines through the real browser service, one search each, and counts.

```sh
export BROWSER_PROVIDER=agentcore AGENTCORE_REGION=us-east-1   # the browser your service uses, and its keys. Unset: Chromium on this computer
export OPENROUTER_API_KEY=...                                  # not needed with --plain
pnpm benchmark --sites all --part 1/8 --run before             # in parts. Every part is added to the run "before"
pnpm benchmark --sites all --plain --run plain                 # plain code only: no model, no model money
pnpm benchmark --sites clustal,411 --person garcia
pnpm benchmark --queries open,one-site --engine google,startpage --run web
pnpm benchmark --budget                                        # what the limits still allow
pnpm benchmark --compare before,after
```

It starts the service of this checkout by itself. Results, and the ledger of visits, are in `.data/benchmark`, which git ignores.

## What it may not do

The rules are in `apps/api/scripts/benchmark-rules.ts`. No option loosens them.

- **Only fixed names:** three that thousands of people share, and one that nobody has. There is no way to name somebody else.
- **At most 6 visits to a site, 40 web queries and 6 US dollars of model money** over the last seven days, counted over all runs of this checkout in `ledger.jsonl`. A visit is written
  down before it is made. Five minutes between two visits to a site, one minute between two queries to an engine, one command at a time. Working in another checkout? Copy
  the ledger there first.
- **Nothing about anybody is kept:** counts and fixed words only. No name, address, page text or picture, and no listing's own page is opened. A last check stops the run
  when a name is about to be written.
- **It stops where the service stops:** at a human check, a refusal, terms or a legal statement to accept, a sign-up, a payment.
- `--log` shows the service's own log on the screen. It can hold names from the pages: do not keep it.

The money comes off the same account as that of your service if they share a key. Look at the balance first: an account that runs dry stops the searches of real people.

## Reading a run

| Result | Meaning |
|---|---|
| `answered` | It listed people (`found`), or said that it has nobody (`none`) |
| `unread` | We were let in and could not read it. Ours to mend. `why` is the service's word: `timed_out`, `no_answer`, ... |
| `wants_something` | An agreement, an email address, a payment or an account comes first. `left_site`: the search is sent on to another company. `no_link`: people were listed, none with a page that can be opened |
| `refused` | "Access denied", 403, 429 |
| `check_at_door`, `check_after_search` | A human check, before or after the name was sent |
| `our_side` | Our browser or model failed. Says nothing about the site |
| `not_visited` | A limit was reached. Not a result: "0 unread" in a run speaks only for the sites it visited |

"First people after" is counted from the start of the command, so it means something only for a run made with one command.

`inCity` counts the listed people in the city that was asked for: a site that lists thirty people and none there did not get the place. For web queries, `onePerson` are results
about one person of the name, and `usable` those of them on a site of the catalog with a full address: the only ones a round can turn into a listing.

## Comparing two runs

`--compare` leaves out what only one run visited. A change is `better` or `worse` only where both runs were let in. Where a door opened or closed it says `luck`: sites
and engines do that from day to day and from one cloud address to the next. Do not call a change of code an improvement for it. For the same reason one run is no measure: make several,
on different days, with the same `--person`.
