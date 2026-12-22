# Sepia browser service

`POST /fill` takes one data-broker privacy form job and has an AI browser agent open the page, type only the values it
was given, get through the CAPTCHA, submit once and return evidence. Built on the open-source
[Browser Use](https://github.com/browser-use/browser-use) agent (pinned `browser-use==0.13.14`) driving the Chromium
build that Playwright installs, with a vision model from OpenRouter.

The request and response match `FillRequest` / `FillResult` in `packages/contracts/src/index.ts`.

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

Callers should allow `timeoutSeconds` + about 60 s, plus queue wait, as their HTTP timeout. When more than
`BROWSER_CONCURRENCY` jobs run and `BROWSER_QUEUE_MAX` wait, `/fill` answers `503` with `Retry-After: 60`.

## Try a real broker form

```bash
uv run python scripts/try_form.py https://www.example-broker.com/optout --headed
uv run python scripts/try_form.py URL --model google/gemini-helium --out /tmp/result.png
uv run python scripts/try_form.py --fixture form-hcaptcha        # local test page with hCaptcha's test sitekey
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
| `BROWSER_CONCURRENCY` | `2` | Jobs that run at once (each is one Chromium, ~300–500 MB). |
| `BROWSER_QUEUE_MAX` | `20` | Jobs that may wait; beyond that `503`. |
| `BROWSER_HEADLESS` | `true` | `false` shows the window (local only). |
| `BROWSER_MAX_STEPS` | `40` | Agent steps per job. The job's `timeoutSeconds` also applies. |
| `BROWSER_CAPTCHA_ATTEMPTS` | `3` | How many tries the agent gets at a CAPTCHA before `captcha_failed`. |
| `BROWSER_COORDINATE_CLICKS` | `true` | Let the model click by screen coordinates (needed for image-grid challenges). |
| `BROWSER_EXECUTABLE_PATH` | Playwright's Chromium | Set in Docker to the bundled Chromium. With `own`, it picks the browser instead of discovery. |
| `BROWSER_OWN_PROFILE_DIR` | `~/.sepia/browser-profile` | `own` only: Sepia's own profile folder, kept between jobs. Never the person's normal profile. |
| `BROWSER_PERSON_WAIT_SECONDS` | `180` | `own` only: how long `wait_for_person` waits for the person to pass a human check (minimum 10). The queue's hard cap exempts this time. |
| `BROWSER_SEARCH_FALLBACKS` | none | Browsers a search tries next, in order, when a site turns the first one away, e.g. `agentcore,cdp`. All attempts share the one time budget. |
| `BROWSER_CDP_URL` | — | `cdp` only: the `wss://` Chrome DevTools address of the hosted browser (`ws://` only for localhost). Secret: never logged, redacted in errors. |
| `BROWSER_CDP_HEADERS` | — | `cdp` only: optional JSON object of headers the endpoint wants. Secret: never logged, redacted in errors. |
| `BROWSER_BLOCK_PRIVATE` | `true` when `MODE` is `self` or `cloud`, else `false` | Refuse a site whose address is loopback, private or cloud metadata. Off in dev, where the fixtures are local. |
| `BROWSER_ALLOWED_HOSTS` | none | Extra names the service answers to, comma-separated. It always answers to `localhost`, `127.0.0.1`, `browser` and `host.docker.internal`; a request addressed to any other name gets `400` (a web page that points its own domain at this computer). |
| `BROWSER_USE_LOGGING_LEVEL` | `warning` | `info` logs every step, **including the typed personal data**. Local debugging only. |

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
4. `input` is checked against the request's values: anything else is refused, except a short answer typed into a
   CAPTCHA box. `send_keys` may press control keys only.
5. CAPTCHAs: the agent sees the screenshot (vision) and the DOM, including cross-origin iframes. It clicks the
   checkbox of hCaptcha / reCAPTCHA / Turnstile, and for image challenges clicks the tiles by coordinates and presses
   Verify, like a person, for up to `BROWSER_CAPTCHA_ATTEMPTS` tries. No solver service, no stealth or fingerprint
   tricks.
6. The model ends with a structured report (`outcome`, `notes`, `confirmation`, `captcha`). The service then checks
   what it can itself: a `submitted` whose final page is off the allowed domains becomes `failed`; an unfinished run
   with a CAPTCHA still on the page becomes `captcha_failed`; a timeout becomes `failed`. The final page is always
   screenshotted.

## People-search: `POST /search`

`POST /search` (`SearchRequest` / `SearchResult` in the contracts) looks a person up on one people-search site and
returns the candidate listings, each with its own screenshot. It shares the `/fill` queue and limits. Read-only by
construction:

- Navigation is limited to the site's own `domains` (plus CAPTCHA widgets; no privacy vendors).
- The only text it may type is `inputs` (name, city, state; age or phone only when given), as in `/fill`.
- Opt-out, removal, account, sign-up, checkout and payment pages are refused (`app/search.py` `forbidden_for_search`):
  a `navigate` there is refused, and a click that lands there is undone by going back.
- Before the agent runs, code tries the site's own search form itself: it fills the first/last (or full) name, city and
  state fields from `inputs` and submits. If the fields are not clearly a people search, or a challenge page is showing,
  or the form would post to an opt-out, account or payment page, it does nothing and the agent starts as usual. The
  agent then reads the results page (`app/prefill.py`).
- The model's report is a pydantic `SearchReport`; listing links off the site's domains are dropped. Code, not the
  model, then opens each listing (pausing between them) and takes its screenshot.
- Logs carry the site's host only, never the search URL or inputs (they hold the person's name).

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
and screenshot; a refused attempt to type an unprovided date of birth ends in `needs_id` with nothing submitted;
`not_found`; job timeout; off-site navigation is blocked. `tests/test_live_llm.py` runs a real model on the same
form and on a page with hCaptcha's official test sitekey `10000000-ffff-ffff-ffff-000000000001` (always passes).
`python tests/fixture_site.py` serves the fixture pages on port 8799 for manual runs.
