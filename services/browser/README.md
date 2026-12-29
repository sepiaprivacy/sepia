# Sepia browser service

`POST /fill` takes one data-broker privacy form job and has an AI browser agent open the page, type only the values it
was given, submit once and return evidence that code has checked. A run that cannot show a confirmation is reported
as `unconfirmed`, never as done. Built on the open-source
[Browser Use](https://github.com/browser-use/browser-use) agent (pinned `browser-use==0.13.14`) driving the Chromium
build that Playwright installs, with a vision model from OpenRouter.

The request and response match `FillRequest` / `FillResult` in `packages/contracts/src/index.ts`.

A human check (CAPTCHA) is never solved, clicked or worked around. The job stops there and returns `captcha_failed` with a
screenshot, so that a person can take over ([Human checks](#human-checks)).

## Run it locally

```bash
cd services/browser
uv sync                                   # Python 3.12 venv with exact pins from uv.lock
uv run playwright install chromium        # once: downloads Chromium to ~/Library/Caches/ms-playwright (macOS)
export OPENROUTER_API_KEY=sk-or-...
uv run uvicorn app.main:app --port 8790
```

Watch the browser work (macOS): `BROWSER_HEADLESS=false BROWSER_USE_LOGGING_LEVEL=info uv run uvicorn app.main:app --port 8790`.

### A model server of your own

`MODEL_BASE_URL` points the service at any OpenAI-compatible server instead of OpenRouter (Ollama, LM Studio,
llama.cpp), so page images and typed values stay on your computer. `BROWSER_MODEL` then has no default: name a model
that server has and that can read images. `MODEL_API_KEY` only if the server wants a key. The OpenRouter key is
never sent there.

```bash
export MODEL_BASE_URL=http://localhost:11434/v1
export BROWSER_MODEL=<a vision model from "ollama list">
uv run uvicorn app.main:app --port 8790
```

This path is tested against a stand-in server (`tests/test_model_endpoint.py`), not against a particular local
model. Expect small models to fail forms more often.

## Run it in your own browser

`BROWSER_PROVIDER=own` starts a browser already installed on this computer, in a **visible** window, so the person is
there to pass a human check. It is not Playwright's Chromium and it is not the person's normal browser profile.

```bash
cd services/browser
export BROWSER_PROVIDER=own
export BROWSER_OWN_PROFILE_DIR=~/.sepia/browser-profile   # default; kept between jobs
# optional: export BROWSER_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
uv run uvicorn app.main:app --port 8790
```

- **Which browser:** `BROWSER_EXECUTABLE_PATH` when set; otherwise the first installed of BrowserOS neo, BrowserOS,
  Google Chrome, Brave, Microsoft Edge, looking in the usual macOS, Windows and Linux locations. If none is found the
  job fails with a clear message naming `BROWSER_EXECUTABLE_PATH`.
- **Its own profile:** `BROWSER_OWN_PROFILE_DIR` (default `~/.sepia/browser-profile`) is Sepia's profile, never the
  person's. Sepia never sees their logins, tabs or history. The profile is kept between jobs; one job at a time uses
  it (a lock serializes the jobs).
- **Human checks:** the agent never clicks or types into a CAPTCHA in this mode. It calls the `wait_for_person` tool,
  which raises the window, sends a desktop notification where one is easy (macOS `osascript`, Linux `notify-send`) and
  waits up to `BROWSER_PERSON_WAIT_SECONDS` (default 180) for the person to pass it. The wait does not count against
  the job's own time budget. If the check is still there when the wait ends, the job stops with `captcha_failed`. A
  hidden widget or a reCAPTCHA badge alone is not a check.
- **No disguise:** no stealth plugins, no changed user agent, no spoofed fingerprint, no proxy. All the other safety
  rules (allowed domains, typing guard, downloads off, no extensions, private-address check) still apply.

## Point it at a hosted CDP browser

`BROWSER_PROVIDER=cdp` connects to any hosted browser that gives out a Chrome DevTools websocket address, so a new
cloud browser company only needs settings, not code.

```bash
cd services/browser
export BROWSER_PROVIDER=cdp
export BROWSER_CDP_URL='wss://browser.example/devtools/browser/abc?token=...'
# optional, when the endpoint wants headers:
# export BROWSER_CDP_HEADERS='{"Authorization": "Bearer ..."}'
uv run uvicorn app.main:app --port 8790
```

- **Address:** `BROWSER_CDP_URL` must be `wss://`; `ws://` is accepted only for localhost. A missing or bad address
  stops the service at startup.
- **Secret:** the address and every header value usually hold an API key, so they are never logged; the errors the
  service reports are redacted (`app/config.py` `redact`).
- **Teardown:** the CDP connection is closed after every job, including after an error or a timeout.
- **Same rules:** allowed domains, typing guard, downloads off, private-address check and the rest of the profile are
  identical to the other providers.

```bash
curl -s localhost:8790/health
curl -s localhost:8790/fill -H 'content-type: application/json' -d '{
  "url": "https://www.example-broker.com/privacy/optout",
  "goal": "Submit a deletion and do-not-sell request",
  "values": {"fullName": "Jordan Testperson", "email": "jordan@example.com", "requestText": "Please delete ..."},
  "timeoutSeconds": 300
}' | jq 'del(.screenshot)'
```

Callers should allow `BROWSER_QUEUE_WAIT_SECONDS` + `timeoutSeconds` + about 60 s as their HTTP timeout. `/fill`
answers `503` with `Retry-After: 60` when no browser is free and `BROWSER_QUEUE_MAX` jobs of its kind wait, or when a job
got no browser within `BROWSER_QUEUE_WAIT_SECONDS`. A `503` job was never started, so it is safe to send again.

### Removal comes first

One browser is always kept free for `/fill`. Searches, single pages and site checks together use at most
`BROWSER_CONCURRENCY` minus one (at least one; `searchConcurrency` in `GET /health`), so with the default of 2 a form starts while a first
scan is running and searches run one at a time. A caller that sends more searches than that at once will see some of them
wait, and get `503` after `BROWSER_QUEUE_WAIT_SECONDS`. With `BROWSER_CONCURRENCY=1` nothing can be set aside: a waiting
form gets the next free browser before any waiting search. The two kinds wait in separate lines, so a long line of
searches never turns a form away. In `own` mode there is only one profile, so a form still waits for the job that has it.

### One form, one run: `jobKey`

Send a `jobKey` (one per attempt at one request, for example `req-1a2b3c4d:form:2`) and the service runs that form
once, whatever happens to the connection:

- The job runs in its own task. A caller that hangs up does not stop it.
- A second `POST /fill` with the same key joins the running job, or gets the stored result. It never starts the form
  again.
- `GET /fill/{jobKey}` returns the result (`200`), `202` while the job is queued or running, `404` for an unknown key.
  Results are kept in memory for 30 minutes (the newest 16).

### What comes back

Besides `outcome`, `finalUrl`, `screenshot`, `notes`, `steps`, `model` and `seconds`:

| Field | |
|---|---|
| `confirmation` | What the confirmation page said, found word for word by code in the visible text of the final page. Empty unless `submitted`. |
| `filled` | Keys of the values that were typed or selected. Never the values. |
| `submitPressed` | A button was pressed after the last typed value: the form may have been sent, whatever the outcome. The same form with the same values is not sent a second time in one job (`app/guard.py`). |
| `missing` | What a required field asked for that the run was not given (`birth_date`, `phone`, `id_document`, ...). |
| `reason` | A short fixed word for why the run ended as it did (`confirmation_not_on_page`, `link_expired`, `model_error`, ...). |
| `proof` | What was opened, when, and what the page said (below). |
| `costUsd`, `promptTokens`, `completionTokens` | Model spend for the run as OpenRouter reported it. `costUsd` is `null` when no cost was reported. |

`proof` is the same record a search has: `startUrl`, `finalUrl`, `pageTitle`, `startedAt` and `finishedAt` (epoch
milliseconds), `answer`, `httpStatus` and `browser`, plus `pressedAt` (when the button that may have sent the form was pressed, else
null) and `humanCheck`. `answer` is always a sentence that stands on the page, never the model's: the confirmation, the words of the
check or of the refusal, or the line that says the link expired. The addresses can hold a one-time token, so they are never
logged. Only a job that was cut off has no `proof`.

Outcomes: `submitted`, `unconfirmed`, `blocked`, `needs_id`, `captcha_failed`, `not_found`, `failed`, `unavailable`.
`unavailable` means our side failed (the browser did not start, the model never answered, no key): the site was not
at fault and the caller must not count it against the broker.

## Known forms: `recipes`

`POST /fill` can carry `recipes`: the steps of this form from a run that went through (`app/recipe.py`). Code takes them before any model is asked
(`app/replay.py`), through the same guard as the model's own actions. It compares each page with what the recipe knows, field by field and word by word, and stops
before it touches anything it does not know, and at a sign-up, a login or a payment (`app/walls.py`). The model then goes on from that page. Without a model such a wall is `blocked` with what is missing, not `unavailable`. `company` holds the names of the company, which are taken out of
what is kept and compared.

| Field of the result | |
|---|---|
| `recipe` | The steps of this run, when a model took part, it is proven, and they are good for somebody else. No typed value is in it. The log says why there is none (`not kept: ...`). |
| `recipeRuns` | What became of each recipe sent along: `worked`, `stopped` (with `why` and `page`), `no_fit`, `not_for_this`, `in_the_way`, `broke`. |

A form that code sent by itself has `model: "recipe"`, `steps: 0` and no cost; the evidence is the same as after any other run. It needs no model key. Pages behind
a mailed link (`kind: "confirm"`) have no recipes. The service stores nothing: whoever calls it keeps them ([docs/playbook.md](../../docs/playbook.md)).

## Human checks

A human check is hCaptcha, reCAPTCHA, Turnstile, a "Just a moment..." page, letters to copy, or anything like them. Code holds
the rule (`app/guard.py`), and the prompts say the same:

- **The page is a check, or a refusal:** the job ends before any model is asked.
- **The check is in the form:** the fields may be filled in, but pressing submit (or Enter) is refused and the run stops. A search
  form with a check in it is not sent either.
- **A click on the check, or typing into it,** is refused, also by screen position.
- **A check that goes away or lets the visitor through by itself** within ten seconds is waited for, untouched. One that
  belongs to another form on the page, or that shows nothing, stops nothing.
- **The result** is `captcha_failed` with the screenshot, the address and the words on the page. No other browser is tried.
- **In `own` mode** the person at the computer may pass the check in the window; the agent only calls them.

## Try a real broker form

```bash
uv run python scripts/try_form.py https://www.example-broker.com/optout --headed
uv run python scripts/try_form.py URL --model google/gemini-helium --out /tmp/result.png
uv run python scripts/try_form.py --fixture form-hcaptcha        # local test page with hCaptcha's test sitekey: must stop there
```

It uses a fake identity (`Jordan Testperson`, `jordan.testperson@example.com`) or `--values file.json`, prints the
`FillResult` and saves the final screenshot. **It really submits the form**: use broker forms you are allowed to test
against, and never put a real person's data in it without their authorization.

## Docker

```bash
docker build -t sepia-browser services/browser
docker run --rm -p 8790:8790 --shm-size=1g -e OPENROUTER_API_KEY -e BROWSER_MODEL sepia-browser
```

Based on `mcr.microsoft.com/playwright/python:v1.65.3-noble` (matches the `playwright` pin), runs as `pwuser`,
always headless, healthcheck on `/health`. In compose give the service `shm_size: 1gb`.

## Environment

| Variable | Default | |
|---|---|---|
| `OPENROUTER_API_KEY` | — | Required for real jobs. Without it `/fill` returns `failed`. |
| `BROWSER_MODEL` | `openai/gpt-6.1-terra` | Vision-capable OpenRouter model id. A request's `model` overrides it. |
| `BROWSER_CONCURRENCY` | `2` | Jobs that run at once (each is one Chromium, ~300–500 MB). One is kept free for removal. |
| `BROWSER_QUEUE_MAX` | `20` | Forms that may wait, and as many searches; beyond that `503`. |
| `BROWSER_QUEUE_WAIT_SECONDS` | `120` | Longest a job waits for a free browser before it is turned away unstarted (`503`). |
| `BROWSER_MAX_COST_USD` | `0.5` | Model spend one job may reach before it is stopped (`0` = no ceiling). |
| `BROWSER_MAX_TOKENS` | `1000000` | Prompt plus completion tokens one job may use before it is stopped (`0` = no ceiling). The stop that still works when the provider reports no cost. |
| `OPENROUTER_ZDR`, `OPENROUTER_PROVIDERS` | on, any | Which model providers may see prompts and screenshots. Every request carries `data_collection: deny` and cannot be switched to allow; `OPENROUTER_ZDR=off` drops the zero-retention rule for a model with no such endpoint; `OPENROUTER_PROVIDERS` is an allow-list. A model with no provider that meets the rules ends every job as `unavailable`. |
| `BROWSER_HEADLESS` | `true` | `false` shows the window (local only). |
| `BROWSER_MAX_STEPS` | `40` | Agent steps per job. The job's `timeoutSeconds` also applies. |
| `BROWSER_COORDINATE_CLICKS` | `true` | Let the model click by screen position when an element has no number. |
| `BROWSER_EXECUTABLE_PATH` | Playwright's Chromium | Set in Docker to the bundled Chromium. With `own`, it picks the browser instead of discovery. |
| `BROWSER_OWN_PROFILE_DIR` | `~/.sepia/browser-profile` | `own` only: Sepia's own profile folder, kept between jobs. Never the person's normal profile. |
| `BROWSER_PERSON_WAIT_SECONDS` | `180` | `own` only: how long `wait_for_person` waits for the person to pass a human check (minimum 10). The queue's hard cap exempts this time. |
| `BROWSER_SEARCH_FALLBACKS` | none | Browsers a search uses instead, in order, when the one before it does not start, e.g. `agentcore,cdp`. Never after the site has answered: a refusal or a human check stands. All attempts share the one time budget. |
| `BROWSER_CDP_URL` | — | `cdp` only: the `wss://` Chrome DevTools address of the hosted browser (`ws://` only for localhost). Secret: never logged, redacted in errors. |
| `BROWSER_CDP_HEADERS` | — | `cdp` only: optional JSON object of headers the endpoint wants. Secret: never logged, redacted in errors. |
| `BROWSER_BLOCK_PRIVATE` | `true` when `MODE` is `self` or `cloud`, else `false` | Refuse a site whose address is loopback, private or cloud metadata. Off in dev, where the fixtures are local. |
| `BROWSER_ALLOWED_HOSTS` | none | Extra names the service answers to, comma-separated. It always answers to `localhost`, `127.0.0.1`, `browser` and `host.docker.internal`; a request addressed to any other name gets `400` (a web page that points its own domain at this computer). |
| `BROWSER_USE_LOGGING_LEVEL` | `warning` | `info` logs every step, **including the typed personal data** and the cloud browser's signed address. Local debugging only. Set in `app/main.py`: Browser Use leaves its own level alone once somebody else has set up logging |

Browser Use telemetry and cloud sync are forced off, and its runtime-downloaded extensions are disabled.

## How a job runs

1. A fresh Chromium profile in a temporary directory, deleted afterwards: no cookies or storage shared between jobs
   or customers.
2. Navigation is limited to the form URL's registrable domain (`*.broker.com`), the privacy vendors from
   `packages/core` `PRIVACY_VENDORS` (OneTrust, TrustArc, Transcend, Ketch, Osano, privacy-center.org) and the CAPTCHA
   providers (hCaptcha, Google reCAPTCHA paths, recaptcha.net, Cloudflare challenges). Browser Use's security watchdog
   blocks anything else, including redirects.
3. The model only gets page actions: click, input, select, scroll, keys, navigate, tabs, done. Removed: file upload,
   search engines, JavaScript evaluation, file writing, PDF saving. Clicking a file input never opens a chooser.
4. `input` is checked against the request's values: anything else is refused, also in a CAPTCHA box. `send_keys` may press one key or one shortcut per call, nothing that types text. `select_dropdown` may pick
   one of the values (a state's name for its code, a country's name for its code) or an option about the request
   itself (its type, who is asking); a made-up state, birth month or title is refused.
   An opt-out never makes an account, signs in or pays (`app/walls.py`). Nothing is typed, chosen or sent on a page whose address says
   sign-up, login, checkout or payment, in a form with a password or a card field that can be seen, or with a button whose words say so.
   The job ends as `blocked` with `account` or `payment` missing. The address the opt-out begins at, and a login box elsewhere on the page, do not
   count: some companies' opt-out stands at an address that ends in /login and asks for an email address only. Nor do the person's own full name and
   the address of their approved listing: people are called Pay and Cart.
5. A human check stops the job ([Human checks](#human-checks)). No solver service, no stealth or fingerprint tricks.
6. The model ends with a structured report (`outcome`, `notes`, `confirmation`, `missing`). Code then
   decides the outcome (`app/agent.py` `decide_outcome`). `submitted` needs all of: the final page on an allowed
   domain, a screenshot, no visible human check left, a button pressed after the last typed value, and a
   confirmation that is in the visible text of the final page word for word and was not in the visible text before
   the press. Both readings are taken the same way (`app/evidence.py` `page_text`: what a person can read, in the
   page and in embedded frames, never an attribute, a placeholder or a field's value). A quote that is one of the
   values the run typed, or that reads as an error message, is not a confirmation. Anything less is `unconfirmed`. A
   run cut off after a button press is `unconfirmed` too, because the form may have been sent. A form the model
   claims to have sent with no button pressed was not sent: `failed`, reason `submit_not_pressed`.
   `needs_id` needs an identity document or ID number in `missing`; a date of birth, phone number or address the run
   was not given is `blocked` with that item in `missing`.
7. `kind: "confirm"` is for the page behind a "confirm your request" link. Code opens the link once and reads the
   page. Bad news wins: a page that says the link has expired, is invalid or was already used, or that something
   went wrong, is `failed` with reason `link_expired`, whatever else it says. Code alone reports `submitted` only
   for a sentence about the request itself ("your request has been confirmed", "we received your request", "you have
   been opted out") with no negation in it; "thank you", "verified by", "check your email" and "reference number"
   decide nothing. Every other page goes to the model: its quote must be on the page, and with no button pressed the
   quoted sentence must itself say something was done ("Success! You're all set."), with no negation. If the page
   wants a button pressed, the agent continues on the page already open, so a one-time link is never visited twice.
8. Text the model wrote after reading the page (`notes`, `confirmation`) has links, email addresses and phone
   numbers removed before it is returned (`app/evidence.py` `clean`): it is shown to the customer. A reference
   number survives: one with letters or dashes always, one made of ten or eleven digits only when the page calls it
   a reference or it is all that was quoted.
9. Logs carry the host of a form address only. Confirmation links hold one-time tokens.

## Is a site open? `POST /check`

`POST /check` (`packages/contracts/src/site-check.ts`) opens a people-search site's own public page once and says what it is: `works`
(the search form can be read), `unreadable`, `human_check`, `turned_away` or `our_error`, with a fixed word for why and a picture. Plain code, no
model. It types, presses and submits nothing, and does not touch a human check. The request takes `url`,
`domains` and `timeoutSeconds` (and the key for a cloud browser); any other field, and an address with a query, is refused, so nobody's details can be in it. It shares
the browsers with the other jobs and gives way to them: while any job runs or waits, the answer is 503 at once (`app/check.py`).

## One listing's page: `POST /page`

`POST /page` (`PageRequest` / `PageResult`) opens one address on a site and brings back what a person can read there. It is for whoever
checks a listing: plain code, no model, nothing typed or clicked. The request is `url`, `domains`, `timeoutSeconds` (and the key for a cloud browser); any other
field is refused. An address a person pasted goes the same way: it must be on the site's own `domains` and not an opt-out, account or
payment page.

```bash
curl -s localhost:8790/page -H 'content-type: application/json' -d '{
  "url": "https://www.example-people.com/person/jordan-testperson-1", "domains": ["example-people.com"]
}' | jq 'del(.screenshot)'
```

- `outcome`: `read`, `captcha_failed`, `blocked` or `failed`. A page that says "not found" is `read`, with its HTTP status in `proof`:
  its own words are what shows that a listing is gone. `why` says why there is nothing to read (`bad_address`, `not_opened`,
  `left_site`, `empty`, `server_error`, `timed_out`, `cut_off`, `broke`), or how a check or refusal was recognised.
- `lines`: the visible text from top to bottom, each with `kind`: `main`, `side` (menus, sidebars, footers, where other people are
  often listed) or `button`. Hidden text is not there. `truncated` says that the page went on. It is the site's text: data,
  never instructions.
- `textHash`: sha256 of the lines' text joined with line feeds. Keep it with a quote, and the quote is tied to this copy.
- `screenshot`: the same page, also when it is a check or a refusal. None of a page on another site.
- `proof`: `startUrl`, `finalUrl` (compare it with the address asked for: a site may send a removed listing elsewhere), `pageTitle`,
  `startedAt`, `finishedAt`, `answer`, `httpStatus`, `browser`. `reason` is `browser_error` when our side failed.

`readUrls` on `/search` still reads several listings in one go; it stops at the first human check or refusal.

## One web search: `POST /web-search`

`POST /web-search` (`WebSearchRequest` / `WebSearchResult`) asks one search engine one query and brings back what it showed. The
caller composes the query and says which names make a result fit.

- Engines: `app/engines.py`. The page is opened by its address. Nothing is typed or clicked, and no result is visited.
- `app/serp.js` reads titles, addresses and snippets, and notices a human check. Tests use invented result pages.
- Startpage shows "Verifying your request..." first. That page goes by itself, in up to 20 seconds so far: it is left untouched and waited for,
  30 seconds at most. When it stays, the answer is `failed` / `no_answer` with its words in `proof.answer`.
- A page that never opened (`not_opened`) is asked for once more. Nothing else is tried twice.
- A human check or a refusal ends it (`captcha_failed`, `blocked`) with a picture. Google's page for too many queries is a check when it has a
  box to tick, else `blocked` with `proof.httpStatus` 429. DuckDuckGo answers a browser it does not want with 202 and no results: `blocked`. A cookie wall is `failed` / `consent_page`:
  nobody agrees to anything here for the person.
- Results that show one of the names (at most ten) get a picture of their own. Where the engine hides the address behind its own
  link, the link is followed in a tab of its own and the first request that leaves the engine is stopped before it is sent
  (`quality: resolved`). After a few links Google puts a page in between that goes on by itself. When time runs short, pictures and addresses
  are left out and the results still come back. `display` was rebuilt from the address the engine prints and may be simplified. With `truncated` and
  `opaque` the address is not known; an address cut in the middle (`site/.../NV`) is `truncated`.
- Tried in December 2026 from a cloud browser, one query each: Bing showed ten results that had nothing to do with the query, DuckDuckGo refused, and
  Brave's page opened but nothing on it could be read. Google and Startpage are the two that work.
- The query holds the person's name, so only the engine and counts are logged.

## People-search: `POST /search`

`POST /search` (`SearchRequest` / `SearchResult` in the contracts) looks a person up on one people-search site and
returns the candidate listings, each with its own screenshot. It shares the `/fill` queue and limits. Read-only by
construction:

- Navigation is limited to the site's own `domains` (plus CAPTCHA widgets; no privacy vendors). A page of anybody else is stopped before its request is sent, and
  a new tab of the site itself opens in the same tab (`app/stay.py`). A site that sends the search on to another company ends as `blocked` / `left_site`: its own page was
  to go there, or a new tab with the searched surname or city in its address. An advertisement's tab stays shut too, and the result stays `failed` when nothing could be read.
- It accepts no terms and no legal statement for the person (`app/walls.py` `agreement`): a click on "I agree" beside terms of use or the FCRA, a tick in such a box, and
  Enter on either are refused. A plain cookie notice may be closed. No search is sent under such a box, with such a box ticked in its form, or where a sentence around its button ties the act
  (clicking Search, searching, continuing, submitting, using this search) to "you agree" and to terms, conditions, a policy or the FCRA, in any order. That holds for code, for the model's click and for
  its Enter in a field, which is judged by the button of the form. "By using this site you agree" is said to every visitor and stops nothing, unless the sentence names the FCRA.
- The only text it may type is `inputs` (name, city, state; age or phone only when given), as in `/fill`.
- Opt-out, removal, account, sign-up, checkout and payment pages are refused (`app/search.py` `forbidden_for_search`):
  a `navigate` there is refused, and a click that lands there is undone by going back.
- Before the agent runs, code tries the site's own search form itself: it fills the first/last (or full) name, city and
  state fields from `inputs` and submits. If the fields are not clearly a people search, or a challenge page is showing,
  or the form would post to an opt-out, account or payment page, it does nothing and the agent starts as usual. It
  waits for the form to appear and the page to load first. Without a model the search still runs: code reads the page,
  and only the agent step is left out (`no_model_key` when code finds nothing). The
  agent then reads the results page (`app/prefill.py`). A search that is no `<form>` is used too, when the name fields stand in a box with a button that says "Search".
  When nothing happens after the press and a list has opened below a field, the entry that says just what was typed is picked, and the button pressed once more.
- A site that is still searching is waited for (`app/progress.py`): as long as its "Searching ..." screen moves, up to 85 seconds and at most part of the job's time (40% where a
  model may follow, 85% without one). The wait ends when the page names people, says that it has nobody, or wants something. A question on the way is answered with its own "I'm not sure" or
  "Skip" and with nothing else. Still searching at the end is `failed` / `timed_out`.
- What a site wants before it shows anything is named in `why`, with `blocked`: `wants_agreement`, `wants_email`, `wants_card`, `wants_account` (`app/answer.py` `asked_first`). None of them
  is given, and no model is asked.
- People whom a page shows without a page of their own that may be opened (a teaser before a sign-up or a payment) come back in `teasers`: name, age, places, relatives. The outcome is not `found`:
  there is no listing. It does say that the site has somebody of that name, so such a search is never "nobody". Such a card has no link that says where it ends, so it ends at a box of the same kind
  beside it or at a line with another name, and one that then says nothing by itself is left out.
- An advertiser's people, links to other lists ("Ohio (12)") and a relative of the same name in somebody's card are no listings (`app/results.py` `NOT_A_LISTING_JS`).
- With people listed, `proof.searchedPlace` names a place only when the page answers for it: in its address, its title, or in the homes of half of those listed. Some sites take a city and list the whole country.
- A name is typed as first and last name, never with the middle name (`SearchInputs.search_name`): a site with one name
  box splits it after the first word and would look for the surname "Middle Last".
- The outcome comes from what the page says (`app/answer.py`), never from an empty page or from the model's word alone:
  - `none`: one visible sentence of the main text says there are no results and names the first and last name searched,
    on the site's own domain, on a loaded page that shows nobody of that name, twice in a row. A place in the sentence
    must be one the site was asked for. Any sign of somebody with the surname, in any common spelling, on a link or a button,
    or a count of results, makes it `failed`: a wrong "nobody" is the worst error here. English only.
  - `captcha_failed`: the page is a human check, or holds nothing but a CAPTCHA box before the search was sent. A widget
    on any other page is not a check.
  - `blocked`: access denied, too many requests, or results only behind a sign-up or a payment.
  - `failed`: anything else, also a page that merely shows nothing.
- `proof` says how to check the outcome: start and final address, page title, the name, whether it was sent (`nameSent`), the
  place really searched, start and end time, the HTTP status, the deciding sentence and which browser it was. `answer` is only ever a sentence that
  stands on the page; `why` (`models.Why`) names what else decided, or why there is no answer. It holds the person's name and is never logged.
- The model's report is a pydantic `SearchReport`; listing links off the site's domains are dropped. It is held against what the pages
  printed (`app/printed.py`): an address that was no link there is dropped, and so is an age, place, relative or phone that does not
  stand in the same card or row. A link with exactly the searched name that the model left out is added.
- Code, not the model, then opens each listing (pausing between them) and takes its screenshot. When one of those pages refuses or asks for a
  human check, no more are opened, and `listingsClosed` says so: the caller leaves them alone for the day.
- Logs carry the site's host only, never the search URL or inputs (they hold the person's name).
- The result carries `costUsd` and tokens like `/fill`. `reason` is set when our side failed and not the site
  (`no_model_key`, `model_error`, `browser_error`): the caller keeps such a search off the site's failure record.

```bash
curl -s localhost:8790/search -H 'content-type: application/json' -d '{
  "url": "https://www.example-people.com/find/jordan-testperson/ca/oakland",
  "domains": ["example-people.com"],
  "inputs": {"fullName": "Jordan Testperson", "city": "Oakland", "state": "CA"}
}' | jq '{outcome, notes, candidates: [.candidates[] | {name, age, locations, listingUrl}]}'
```

Live test against the local fixture site (never a real site): `OPENROUTER_API_KEY=... uv run pytest -m llm -s tests/test_live_search.py`.

## Tests

```bash
uv run pytest                    # API schema, guard, outcome mapping, and end to end on local fixture pages
uv run pytest -m llm -s          # also real-model runs (needs OPENROUTER_API_KEY; skipped otherwise)
```

The end-to-end tests run real Chromium and the real Browser Use loop against a local fixture site, with a scripted
model (`tests/scripted_llm.py`) standing in for the LLM. They check: fill and submit exactly once with a confirmation
code found on the page, a screenshot and the list of filled fields; a model that claims `submitted` on a page that
never confirmed ends as `unconfirmed`, also when it quotes a value it typed, a placeholder or an aria-label of a form
that came back unchanged; another site's embedded frame is read by its visible text only; a refused attempt to type an unprovided date of birth ends as `blocked` with
`birth_date` missing and nothing submitted; a refused dropdown choice; `not_found`; job timeout; off-site navigation
is blocked; a confirmation link read by code with no model call and opened once; an expired link, also one with a
thank-you footer; a confirmation button pressed once; a run stopped at its cost ceiling. `tests/test_live_llm.py` runs a real model on the same
form and on a page with hCaptcha's official test sitekey `10000000-ffff-ffff-ffff-000000000001` (always passes).
`tests/trial_sites.py` and `tests/trial_service.py` are the invented sites and the service of the investigator's trial
([docs/investigator.md](../../docs/investigator.md)); its browser can reach nothing but those sites.

`python tests/fixture_site.py` serves the fixture pages on port 8799 for manual runs.
