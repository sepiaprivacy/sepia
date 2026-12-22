# Conventions every package follows

## Environment variables (one `.env` at the repo root; `.env.example` documents them)

`.env.example` is the complete list: every variable the code reads is there with a one-line explanation, and
`test/env-example.test.ts` fails when one is missing or stale. The table below gives the longer story for the ones
that need it.

| Variable | Used by | Values / example |
|---|---|---|
| `MODE` | all | `dev` \| `self` \| `cloud` |
| `HOST`, `PORT` | api | Where the API listens. `HOST` unset: `127.0.0.1` in self mode, `0.0.0.0` otherwise. The Docker image sets `0.0.0.0`; compose publishes the port on `API_BIND` (127.0.0.1) only |
| `SELF_API_TOKEN` | api (self) | Secret. Self mode has no sign-in, so every request carries `Authorization: Bearer <token>` (`apps/api/src/local-guard.ts`, which also checks Host and Origin). `scripts/dev.sh` generates it; unset, one is created under `FILES_DIR`. The web build gets it as `EXPO_PUBLIC_SELF_TOKEN` |
| `DATABASE_URL` | api, agent | `postgres://sepia:sepia@localhost:5432/sepia` |
| `PUBLIC_URL` | api | Base URL of the API, e.g. `http://localhost:8787` / `https://api.example.com` |
| `APP_URL` | api | Base URL of the web app, e.g. `http://localhost:8081` / `https://app.example.com` |
| `BETTER_AUTH_SECRET` | api | 32+ random bytes |
| `ENCRYPTION_KEY` | db | 32 bytes, base64 — encrypts PII columns |
| `FILES_DIR` / `S3_BUCKET` | api, agent | Local folder for raw mail + screenshots, or the S3 bucket in cloud |
| `MAIL_DRIVER` | mail | `mailpit` \| `smtp` \| `ses` |
| `NOTIFY_DOMAIN` | api, mail | Sender domain for customer email (sign-in links, invites): `notify.sepiaprivacy.com`. Defaults to `MAIL_DOMAIN` |
| `MAIL_DOMAIN` | mail | Domain customer mailboxes live on: `mail.localhost` (dev), your mail domain (cloud) |
| `MAILPIT_SMTP_HOST`, `MAILPIT_SMTP_PORT`, `MAILPIT_API_URL` | mail | `localhost`, `1025`, `http://localhost:8025` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` | mail (self) | The person's own mailbox |
| `IMAP_HOST`, `IMAP_PORT`, `IMAP_USER`, `IMAP_PASS`, `IMAP_SECURE` | mail (self) | Same mailbox, for replies. Read-only. Failure notices found there are handled as bounces (`packages/mail/src/bounce.ts`) |
| `IMAP_BACKFILL_DAYS`, `IMAP_STATE_FILE` | mail (self) | Read mail from the last N days on first start (default 0); where the read position is kept (default under `FILES_DIR`) |
| `MAIL_MAX_PER_SECOND` | mail | Sends per second per process (default 5) |
| `SELF_MAILBOX` | mail (self) | The address letters are sent from in self mode |
| `AWS_REGION`, `SES_INBOUND_BUCKET`, `SES_SNS_TOPIC_ARN`, `SES_EVENTS_TOPIC_ARN`, `SES_CONFIGURATION_SET` | mail (cloud) | |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | mail, api (cloud) | The app's IAM user keys (from OpenTofu output) |
| `MAIL_OUTBOUND_DRIVER` | mail | `postmark` sends through Postmark while `MAIL_DRIVER` keeps receiving. Empty: `MAIL_DRIVER` sends too |
| `POSTMARK_SERVER_TOKEN`, `POSTMARK_NOTIFY_SERVER_TOKEN` | mail (cloud) | Postmark server token; optional second server for customer email (defaults to the first) |
| `POSTMARK_LETTERS_STREAM`, `POSTMARK_NOTIFY_STREAM` | mail (cloud) | Transactional stream ids: `broker-letters` (MAIL_DOMAIN), `outbound` (NOTIFY_DOMAIN) |
| `POSTMARK_WEBHOOK_SECRET` | api, mail (cloud) | Basic auth password Postmark sends to `POST /api/mail/postmark` (24+ characters; required in cloud with Postmark) |
| `MAIL_REDIRECT_TO` | mail | Staging safety: every outbound letter goes here instead |
| `POSTMARK_BROADCAST_STREAM` | api, mail (cloud) | Postmark Broadcast stream for opt-in marketing email: `product-updates`. Must differ from the letters and notify streams. docs/marketing.md |
| `MARKETING_DOMAIN`, `MARKETING_FROM` | api, mail | Marketing sending domain and From: `news.sepiaprivacy.com`, `Sepia Privacy <updates@news.sepiaprivacy.com>`. Must differ from `MAIL_DOMAIN` and `NOTIFY_DOMAIN` |
| `COMPANY_POSTAL_ADDRESS` | api | Legal name and postal address in every marketing email (CAN-SPAM). Empty: marketing email refuses to send |
| `MARKETING_AUTOMATIONS` | api | `on`: the hourly lifecycle email ("Your audit found N listings"). Default off; needs `COMPANY_POSTAL_ADDRESS` |
| `MARKETING_BETA_FREE_SEGMENT` | api | Testing only. `1`: while `BILLING_MODE=beta`, accounts without a bought plan count as free for the `free_not_upgraded` segment |
| `OPENROUTER_API_KEY` | agent, browser | Not needed with `MODEL_BASE_URL` |
| `MODEL_BASE_URL`, `MODEL_API_KEY` | agent, browser | Any OpenAI-compatible server instead of OpenRouter, e.g. Ollama at `http://localhost:11434/v1` (`packages/agent/src/endpoint.ts`). The OpenRouter key is never sent there. Costs are reported as 0 |
| `AGENT_MODEL` / `AGENT_MODEL_STRONG` | agent | Model ids: cheap default / escalation. OpenRouter defaults when empty. Required with `MODEL_BASE_URL` (the strong one then defaults to `AGENT_MODEL`) |
| `AGENT_MAX_STEPS`, `AGENT_MAX_COST_USD` | agent | Per turn: model requests (default 30) and model spend in US dollars (default 0.25) |
| `BROWSER_MODEL` | browser | Vision-capable model id for form filling. No default with `MODEL_BASE_URL` |
| `BROWSER_BLOCK_PRIVATE` | browser | Refuse a site whose address is loopback, private or cloud metadata. Unset: `true` when `MODE` is `self` or `cloud`, `false` in dev, so local fixtures work |
| `BROWSER_ALLOWED_HOSTS` | browser | Extra names the service answers to, comma-separated. It always answers to `localhost`, `127.0.0.1`, `browser` and `host.docker.internal`, and gives 400 to a request addressed to any other name (DNS rebinding) |
| `BROWSER_PROVIDER` | browser | `local` (default: Playwright's Chromium in the container) \| `agentcore` (Amazon Bedrock AgentCore Browser) \| `own` (a browser installed on this computer, visible, so the person can pass a human check) \| `cdp` (any hosted browser that gives out a Chrome DevTools websocket address). Anything else is rejected at startup |
| `BROWSER_SEARCH_FALLBACKS` | browser | Browsers a people-search moves on to, in order, when a site turns the first one away, e.g. `agentcore,cdp` (default none). Searches only: a form is never sent twice |
| `AGENTCORE_BROWSER_ID` | browser (agentcore) | Browser identifier to start sessions on (default `aws.browser.v1`) |
| `AGENTCORE_REGION` | browser (agentcore) | AWS region for the AgentCore client and the SigV4 signature (default `us-east-1`) |
| `BROWSER_CDP_URL` | browser (cdp) | The hosted browser's Chrome DevTools websocket address. Must be `wss://` (`ws://` is accepted only for localhost). This value usually carries an API key: it is never logged, and errors are redacted |
| `BROWSER_CDP_HEADERS` | browser (cdp) | Optional JSON object of headers the endpoint expects, e.g. `{"Authorization": "Bearer ..."}`. Also secret: never logged, redacted in errors |
| `BROWSER_OWN_PROFILE_DIR` | browser (own) | Sepia's own profile folder, kept between jobs (default `~/.sepia/browser-profile`). Never the person's normal profile |
| `BROWSER_PERSON_WAIT_SECONDS` | browser (own) | How long `wait_for_person` waits for the person to pass a human check before `captcha_failed` (default 180, minimum 10) |
| `BROWSER_URL` | agent | `http://localhost:8790` (`http://browser:8790` in compose; `COMPOSE_BROWSER_URL` overrides that, e.g. for `scripts/dev.sh --self --own-browser`) |
| `BROWSER_MODEL_STRONG` | agent, api | Browser model for the second try at a failed form, search or confirmation link (people-search). Unset: the service's `BROWSER_MODEL` |
| `PEOPLE_SEARCH_MODE` | api, agent | `dry_run` (default: search and screenshot, never submit) \| `approve` (submit only listings the customer confirmed) \| `auto` (the product: everything unattended). Anything else is `dry_run`. Per-profile override: `pnpm --filter @sepia/api people-search mode <email> <mode>` |
| `PEOPLE_SEARCH_CONCURRENCY` | api | Sites searched at once per scan (default 2, max 4) |
| `PEOPLE_SEARCH_RETRY_DELAY_MS` | api | Pause before re-trying a failed site search on the stronger model (default 30000) |
| `LISTING_RESEARCH_MAX_COST_USD` | api | Model spend per scan for telling people with the same name apart (default 0.01; 0 = off). The agent opens unclear listings and reports facts; code checks each fact is on the page and decides |
| `FAMILY_BETA` | api | `1` gives new households 4 seats (Family) while `BILLING_MODE=beta`. On by default in dev, off in cloud and self |
| `BILLING_MODE` | api | `beta` (default: every account behaves as paid, nothing charged) \| `live` (plans enforced: free accounts get the audit, not removal). docs/billing.md |
| `REVENUECAT_SECRET_KEY` | api | Secret. RevenueCat secret API key (v1) for the REST reconcile. Required in cloud when `BILLING_MODE=live` |
| `REVENUECAT_WEBHOOK_AUTH` | api | Secret. Exact `Authorization` header RevenueCat sends to `POST /api/billing/revenuecat`. Unset: the route is 404. Required in cloud when live |
| `EXPO_PUBLIC_REVENUECAT_IOS_KEY` / `_ANDROID_KEY` / `_WEB_KEY` | app | Public RevenueCat SDK keys per platform. Unset: that platform stays on the beta provider |
| `WAITLIST_MODE` | api | `on` (default in cloud): no new accounts, `POST /api/waitlist` collects emails \| `off` (default in dev and self): sign-ups open. docs/deploy.md "Waitlist" |
| `WAITLIST_ALLOW` | api | Emails or domains (comma-separated) that may still create an account while `WAITLIST_MODE=on`: the team and testers |
| `SITE_ORIGIN` | api | Marketing site origin(s) allowed to call `/api/waitlist`, comma-separated (default `https://sepiaprivacy.com`; plus localhost:4321 outside cloud) |
| `PUBLIC_WAITLIST` | site (build) | `true` (default): sign-up CTAs open the waitlist form, Sign in hidden \| `false`: they link to the app |
| `PUBLIC_API_URL` | site (build) | API the waitlist form posts to (default `https://api.sepiaprivacy.com`; `http://localhost:8787` in `astro dev`) |
| `EXPO_PUBLIC_WAITLIST` | app | `true`: /register shows the waitlist without asking the API (otherwise `GET /api/waitlist/status` decides) |
| `LETTERS_PER_DAY` | agent | First letters per customer per day (default 20) |
| `FORMS_PER_DAY` | agent | Broker web forms tried per customer per day, first contacts and retries together (default 5). A failed form is tried again after 1, 3, 7 and then every 30 days; `pnpm --filter @sepia/api removals` lists what is failing |
| `PEOPLE_SEARCH_AI` | api | Who gets model-driven scans: `paid` (default: a bought plan, also during the beta, or self-hosted with a key), `on`, `off`. Everyone else gets the free audit: plain code on the sites marked `plainSearch`, no model calls |
| `EXPO_PUBLIC_API_URL` | app | API base URL the Expo app calls |
| `EXPO_PUBLIC_MODE` | app | Mirrors `MODE` so the app skips sign-in in `self` |

## Package entry points (names the integration relies on)

- `@sepia/mail`: `export function createMailDriver(env: NodeJS.ProcessEnv): MailDriver`
- `@sepia/agent`: `export function createAgentRunner(deps: { store: Store; mail: MailDriver; browser: BrowserClient; env: NodeJS.ProcessEnv; removal?: (profileId: string) => Promise<boolean> }): AgentRunner`
  (`removal`: the API's billing check; without a plan every removal tool refuses, docs/billing.md)
  and `export function createBrowserClient(env: NodeJS.ProcessEnv): BrowserClient`
  and `export function applyEffects(...)` (deterministic executor of `core` transition effects)
- `@sepia/db`: `export function createDb(url: string)`, `export function createStore(db): Store`, `export { schema }`
- `apps/api`: `pnpm --filter @sepia/api start` runs `tsx src/main.ts` on port 8787; `pnpm --filter @sepia/api migrate` applies migrations
- `services/browser`: `uv run uvicorn app.main:app --port 8790`; `POST /fill`, `POST /search`, `GET /health`
- `apps/api`: `pnpm --filter @sepia/api people-search mode|scan <email or profile id> ...` (operator only)
- `apps/api`: `pnpm --filter @sepia/api marketing preview|test|send|segments|status ...` (operator only, docs/marketing.md)
- `@sepia/mail`: `export function createMarketingSender(env, deps?): MarketingSender` (opt-in product email on its own
  Postmark broadcast stream and domain; refuses the letters' or notify streams and domains)
- `apps/api`: `pnpm --filter @sepia/api waitlist count|list [n]|export <file.csv>|invite <n>|remove <email>` (operator only)
- `apps/app`: Expo (expo-router) for iOS, Android and web; `pnpm --filter @sepia/app web` / `ios` / `android`; `expo export -p web` builds the static web app

## Rules

- TypeScript strict, ESM, Node 22, pnpm 10. Exact dependency versions, each published at least two weeks ago.
- `packages/core` (law table, letters, state machine), the data in `packages/broker-data` and `packages/contracts`
  are what everything else relies on. Change them in a pull request of their own, with a source for every changed
  fact (CONTRIBUTING.md), and say in the description which contract changed.
- Letters are only ever produced by `@sepia/core` `letter()`. Models never write legal text.
- Never upload or request identity documents. Never open links from mail unless `core.linkAllowed()` says so.
- Every action that changes a request goes through `core.transition()` and writes an `events` row.
- Do not add anything that solves, evades or works around CAPTCHAs, human checks or bot detection: no solvers, no
  stealth, no fingerprint changes, no proxies.
- No real personal data, names, mailboxes, IP addresses or cloud account ids in the repo. Tests use `example.com`,
  `example.org` and made-up people, and never call a real broker, mail provider or model provider.
- Every environment variable the code reads is in `.env.example` with a one-line explanation.
- Commit messages say what changed and why, in plain words.
