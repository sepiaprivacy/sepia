# Conventions every package follows

## Environment variables (one `.env` at the repo root; `.env.example` documents them)

`.env.example` is the complete list: every variable the code reads is there with a one-line explanation, and
`test/env-example.test.ts` fails when one is missing or stale. The table below gives the longer story for the ones
that need it.

| Variable | Used by | Values / example |
|---|---|---|
| `MODE` | all | `dev` \| `self` \| `cloud` |
| `COMPOSE_PROJECT_NAME` | docker compose, `scripts/dev.sh` | Name of this install in Docker (default `sepia`): prefix of its containers, volumes and images. One per install on a computer, never changed later. `scripts/dev.sh` refuses a name that belongs to another folder |
| `AUDIT_ONLY` | api (self) | `1`: the audit and nothing else. No mailbox or model is needed or used. The mail driver and the browser's form filling are replaced by ones that refuse (`apps/api/src/audit-only.ts`), no agent turn runs and no profile has removal. `scripts/dev.sh --audit` writes it, `--self` clears it. Refused at startup outside self mode, or with a value that is not recognized |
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
| `POSTMARK_UPDATES_STREAM` | mail (cloud) | Optional transactional stream for progress email (NOTIFY_DOMAIN), apart from sign-in links. Empty: the notify stream. Never the letters stream. docs/customer-updates.md |
| `POSTMARK_WEBHOOK_SECRET` | api, mail (cloud) | Basic auth password Postmark sends to `POST /api/mail/postmark` (24+ characters; required in cloud with Postmark) |
| `MAIL_REDIRECT_TO` | mail, api | Staging safety: every outbound email goes here instead. With `MODE=cloud` sign-in links never do, and the API refuses to start with it and `WAITLIST_MODE=off`: sign-in links of new people would go to one address. To open sign-ups with no letter going out, use `OUTBOUND_PAUSED` |
| `MAIL_PLAN_PER_MONTH` | api | Emails the provider's plan includes per calendar month (UTC). From four fifths of it the health check warns the operator and progress email waits; from nine tenths letters to brokers wait, and letters alone: replies are read, forms and opt-outs go on. The last tenth is for sign-in links, security and plan email. Empty: no early warning and no room kept. A provider that refuses to send is always reported (`apps/api/src/mail-watch.ts`) |
| `CUSTOMER_UPDATES`, `UPDATES_ALLOW` | api | Progress email to customers, `on` or `off` (docs/customer-updates.md). Off: only what needs the person is written, and the app says so and offers no pace (`Me.notifications.updates`). Default on in dev and self, off in cloud. `UPDATES_ALLOW`: addresses or domains that get it while it is off |
| `POSTMARK_BROADCAST_STREAM` | api, mail (cloud) | Postmark Broadcast stream for opt-in marketing email: `product-updates`. Must differ from the letters and notify streams. docs/marketing.md |
| `MARKETING_DOMAIN`, `MARKETING_FROM` | api, mail | Marketing sending domain and From: `news.sepiaprivacy.com`, `Sepia Privacy <updates@news.sepiaprivacy.com>`. Must differ from `MAIL_DOMAIN` and `NOTIFY_DOMAIN` |
| `COMPANY_POSTAL_ADDRESS` | api | Legal name and postal address in every marketing email (CAN-SPAM). Empty: marketing email refuses to send, and the hosted service cannot open sign-ups |
| `MARKETING_AUTOMATIONS` | api | `on`: the hourly lifecycle email ("After your audit"). Default off; needs `COMPANY_POSTAL_ADDRESS` |
| `MARKETING_BETA_FREE_SEGMENT` | api | Testing only. `1`: while `BILLING_MODE=beta`, accounts without a bought plan count as free for the `free_not_upgraded` segment |
| `OPENROUTER_API_KEY` | agent, browser | Not needed with `MODEL_BASE_URL` |
| `MODEL_BASE_URL`, `MODEL_API_KEY` | agent, browser | Any OpenAI-compatible server instead of OpenRouter, e.g. Ollama at `http://localhost:11434/v1` (`packages/agent/src/endpoint.ts`). The OpenRouter key is never sent there. Costs are reported as 0 |
| `OPENROUTER_PROVIDERS` | agent, browser | Allow-list of model providers, comma-separated OpenRouter slugs (`anthropic,google-vertex`). Empty: any provider that meets the data rules. Every request always carries `data_collection: deny` |
| `OPENROUTER_ZDR` | agent, browser | `off` drops the "zero data retention endpoints only" rule (for a model with no such endpoint). Default on |
| `INBOUND_TRUST_STORED_VERDICTS` | api (cloud) | `1`: mail collected from the inbound bucket after an outage is checked against the `Authentication-Results: amazonses.com` header SES stores with it, so the agent can act on it. Default off: such mail is kept and shown to the customer as unverified. Turn on only after checking a real stored message (`apps/api/src/inbound-copy.ts`) |
| `OPERATOR_EMAIL` | api | Where the health check emails alerts. Empty: alerts only reach the log (an error is logged at every start in cloud) |
| `ADMIN_EMAILS` | api (hosted) | Who may use the admin panel: whole addresses, comma-separated. Empty (default): there is no panel and every admin route is 404. Refused at startup in self mode, with a domain in it, or with `REVIEW_EMAIL` in it. [admin.md](admin.md) |
| `ADMIN_COST_FIXED_MONTH_USD`, `ADMIN_COST_PER_SALE_USD`, `ADMIN_COST_PER_SALE_PERCENT` | api (hosted) | What the service costs whoever runs it, for the panel's estimate: a month, and the fixed part and the percent of each yearly sale. No defaults: empty is shown as "not set" |
| `SITE_CHECKS` | api (hosted) | `on`: each people-search site's own search page is opened about once a day, one at a time, with no name typed and no customer's data, and the panel shows whether it works. Default `off`. Refused at startup in self mode. [admin.md](admin.md) "Site checks" |
| `OUTBOUND_PAUSED` | api | `1`: hold every outgoing letter, web form, opt-out and confirmation link and stop agent turns. What was due is queued and goes out when the hold ends. Sign-in, account email, audits and inbound mail go on, and the app says that letters have not started. Without a restart: `pnpm --filter @sepia/api ops hold-letters on` |
| `OPS_ALERT_REPEAT_HOURS`, `OPS_INBOUND_SILENT_HOURS`, `OPS_BACKUP_MAX_AGE_HOURS`, `OPS_DISK_MAX_PERCENT`, `OPS_ERRORS_PER_HOUR`, `OPS_EXPECT_BACKUP` | api | Health check thresholds (defaults 12, 72, 26, 85, 3; the backup check is on in cloud) |
| `RATE_LIMIT_SIGN_IN_PER_EMAIL`, `_SIGN_IN_PER_EMAIL_DAY`, `_SIGN_IN_PER_EMAIL_ALL`, `_SIGN_IN_PER_IP`, `_SIGN_IN_PER_IP_DAY`, `_SIGN_UPS_PER_IP` | api | Rate limits on sign-in links and new accounts: one address from one network (5 per 15 min, 10 per day), that address from all networks (50 per day), one network (60 per hour, 200 per day), new accounts per network (50 per day). An IPv6 network is its first 64 bits. Kept in memory: a restart resets them. `apps/api/src/limits.ts` |
| `RATE_LIMIT_EMAILS_PER_LOGIN`, `_EMAILS_PER_ADDRESS`, `_EMAILS_PER_IP`, `_EMAILS_PER_PERSON` | api | Rate limits on confirmation emails: per login (20 per hour), per target address (5 per day), per network (30 per day), and per person, by their sign-in address, over every profile and also after deleting the account (30 in 30 days) |
| `RATE_LIMIT_SCANS_PER_LOGIN`, `_CODES_PER_LOGIN`, `_CODES_PER_IP` | api | Rate limits on scans (8 per day) and on access codes tried (10 per day per account, 50 per network) |
| `RETENTION_REJECTED_LISTING_DAYS`, `RETENTION_RESULTS_SCREENSHOT_DAYS` | api | Days before a "not me" listing is emptied (7) and a results-page screenshot is deleted (30). [retention.md](retention.md) |
| `BACKUP_PASSPHRASE` | backup | Required in production: dumps are encrypted with it before upload. `BACKUP_UNENCRYPTED=yes` is the only way to run `backup.sh` without one |
| `AGENT_MODEL` / `AGENT_MODEL_STRONG` | agent | Model ids: the default, and the one that gives unclear and closing replies their second reading. Set both to the same id and that model reads those replies twice. OpenRouter defaults when empty. Required with `MODEL_BASE_URL` (the strong one then defaults to `AGENT_MODEL`) |
| `AGENT_MAX_STEPS` | agent | Model requests per turn (default 30); tool calls per turn are capped at the same number |
| `BROWSER_MODEL` | browser, api | Vision-capable model id for form filling. No default with `MODEL_BASE_URL`: without it people-search is plain code only (`browserModelConfigured`), and forms cannot be filled in |
| `BROWSER_BLOCK_PRIVATE` | browser | Refuse a site whose address is loopback, private or cloud metadata. Unset: `true` when `MODE` is `self` or `cloud`, `false` in dev, so local fixtures work |
| `BROWSER_ALLOWED_HOSTS` | browser | Extra names the service answers to, comma-separated. It always answers to `localhost`, `127.0.0.1`, `browser` and `host.docker.internal`, and gives 400 to a request addressed to any other name (DNS rebinding) |
| `BROWSER_PROVIDER` | browser | `local` (default: Playwright's Chromium in the container) \| `agentcore` (Amazon Bedrock AgentCore Browser) \| `own` (a browser installed on this computer, visible, so the person can pass a human check) \| `cdp` (any hosted browser that gives out a Chrome DevTools websocket address). Anything else is rejected at startup |
| `BROWSER_SEARCH_FALLBACKS` | browser | Browsers a people-search uses instead, in order, when the one before it does not start, e.g. `agentcore,cdp` (default none). Never after a site has answered: a refusal or a human check stands. Searches only: a form is never sent twice |
| `AGENTCORE_BROWSER_ID` | browser (agentcore) | Browser identifier to start sessions on (default `aws.browser.v1`) |
| `AGENTCORE_REGION` | browser (agentcore) | AWS region for the AgentCore client and the SigV4 signature (default `us-east-1`) |
| `BROWSER_CDP_URL` | browser (cdp) | The hosted browser's Chrome DevTools websocket address. Must be `wss://` (`ws://` is accepted only for localhost). This value usually carries an API key: it is never logged, and errors are redacted |
| `BROWSER_CDP_HEADERS` | browser (cdp) | Optional JSON object of headers the endpoint expects, e.g. `{"Authorization": "Bearer ..."}`. Also secret: never logged, redacted in errors |
| `BROWSER_OWN_PROFILE_DIR` | browser (own) | Sepia's own profile folder, kept between jobs (default `~/.sepia/browser-profile`). Never the person's normal profile |
| `BROWSER_PERSON_WAIT_SECONDS` | browser (own) | How long `wait_for_person` waits for the person to pass a human check before `captcha_failed` (default 180, minimum 10) |
| `BROWSER_URL` | agent | `http://localhost:8790` (`http://browser:8790` in compose; `COMPOSE_BROWSER_URL` overrides that, e.g. for `scripts/dev.sh --self --own-browser`) |
| `BROWSER_MODEL_STRONG` | agent, api | Browser model for the second try at a failed form or search. Unset: a broker form gets no second try in the same turn (the same model would fail the same way); people-search uses the service's `BROWSER_MODEL` |
| `BROWSER_MAX_COST_USD` | browser | Model spend one browser job may reach before it is stopped (default 0.5; 0 = no ceiling) |
| `BROWSER_MAX_TOKENS` | browser | Prompt plus completion tokens one browser job may use before it is stopped (default 1000000; 0 = no ceiling). The stop that still works when the provider reports no cost |
| `BROWSER_CONCURRENCY`, `BROWSER_QUEUE_MAX` | browser | Jobs that run at once (default 2; each is one Chromium) and that may wait (default 20 forms and 20 searches). One browser is kept free for removal, so searches use at most `BROWSER_CONCURRENCY` minus one (`searchConcurrency` in `GET /health`) |
| `BROWSER_QUEUE_WAIT_SECONDS` | browser, agent | How long a job may wait for a free browser before it is turned away unstarted with 503 (default 120). The agent's client waits this long, plus the job's time limit, plus 90 s |
| `REQUEST_VOICE` | agent | In whose voice a web form speaks. `consumer` (default): as the person, like every letter. `agent`: as their authorized agent, and only for a broker with no email address, which never gets a letter (one reference, one voice: `core.formVoice`). Always `consumer` with `MODE=self` |
| `AUTHORIZED_AGENT_NAME` | agent | The agent's name as the signed authorization gives it (default `Sepia Privacy`). Used only with `REQUEST_VOICE=agent` |
| `PEOPLE_SEARCH_MODE` | api, agent | `approve` (the customer confirms "that's me", then Sepia submits the opt-out) \| `dry_run` (search and screenshot, never submit). Unset: `approve` when `MODE=cloud`, `dry_run` in `dev` and `self`. A value that is not recognised is `dry_run`. `auto` (sure matches removed without asking) is never a default: here it reads as `approve`, and the operator sets it for one profile with `pnpm --filter @sepia/api people-search mode <email> auto` |
| `PEOPLE_SEARCH_EXTRA_SEARCHES` | api | Searches per site beyond the first, for the other names and past cities the person listed (default 3, 0 = off). Plain code only: they never call the model |
| `PEOPLE_SEARCH_EXTRA_AI_SEARCHES` | api | The same on sites only the model can read (default 0, at most 2). Each is a paid model run on every scan, and no per-profile cap covers searches yet |
| `PEOPLE_SEARCH_NAMES_PER_YEAR` | api | Different names one account may have searched in a year: its own, its dependents', and every "other name" listed on those profiles (default 7; a plan that is on for more than 5 people makes room for them and two corrections). An other name must also share the first name or the surname of the legal name. Not applied in `self` |
| `PEOPLE_SEARCH_CONCURRENCY` | api | Sites searched at once per scan (default 2, max 4) |
| `PEOPLE_SEARCH_RETRY_DELAY_MS` | api | Pause before re-trying a failed site search on the stronger model (default 30000) |
| `LISTING_RESEARCH_MAX_COST_USD` | api | Model spend per scan for telling people with the same name apart (default 0.01; 0 = off). The agent opens unclear listings and reports facts; code checks each fact is on the page and decides. Never in the free audit. What a scan spent is stored on the scan (`people_search_scans.cost_micros`) |
| `INVESTIGATOR`, `INVESTIGATOR_ALLOW` | api | `off` (default): scans run in a fixed order. `shadow`: they do, and a model's choices are written down next to them; it costs model money and visits nothing. `on`: a model leads each person's search step by step (docs/ARCHITECTURE.md "The investigator"). Anything else is refused at startup. `INVESTIGATOR_ALLOW`: addresses or domains it is `on` for whatever the switch says; a dependent counts with the owner and admins of their household. `ops investigator stop` stands over both |
| `INVESTIGATOR_MODEL` | agent, api | Model id of the lead and of the checker that reads saved pages. Any OpenRouter model, or one `MODEL_BASE_URL` serves. Default `AGENT_MODEL`. An `:online` model is refused: it would send the prompt to a web search |
| `INVESTIGATOR_LEAD_USD`, `INVESTIGATOR_ROUND_USD` | api | Model dollars one round may cost: the lead and the checker (default 0.25), and all of it with the site searches (default 1). At the first the round goes on in the default order; at the second only plain code goes on. The second counts the removal forms and mailed links of the round too, and never holds one back: paid searching stops first. Money for a site search by a model is set aside before it starts, and before each second try, so searches that run at once stay inside it too. Between rounds the lead has the first amount, and `INVESTIGATOR_MAX_WAKES`, for a calendar month of removal work. The spend caps hold as well |
| `INVESTIGATOR_MAX_JOBS`, `INVESTIGATOR_MAX_WAKES`, `INVESTIGATOR_ROUND_HOURS`, `INVESTIGATOR_WORKERS`, `INVESTIGATOR_OPEN_ROUNDS` | api | Where one round stops (default 150 jobs, 40 wakings of the lead and one more for each site of the round, 6 hours), jobs at once over all customers (default 2), and rounds under way at once (default 3). Other rounds wait in line, and their hours begin when they open. Free audits never wait |
| `WEB_SEARCH` | api | `on`: the investigator also asks search engines, in our own browser. Default `off`. Before it goes on: build the site with `PUBLIC_WEB_SEARCH_ENGINES` and read the engines' terms, some of which do not allow automated searches |
| `WEB_SEARCH_ENGINES` | api | The engines in the order they are asked (default `google,startpage`; also `duckduckgo`, `bing`, `brave`, `mojeek`) |
| `WEB_SEARCHES_PER_ROUND`, `WEB_SEARCH_GAP_SECONDS` | api | Queries per person per round (default 8), and seconds between two queries to one engine over all customers (45). On for everybody with removal until they turn it off under Information. An engine that says "too many" (429) is left alone for half an hour, one that asks for a human check for at least six |
| `PUBLIC_WEB_SEARCH_ENGINES` | site (build) | The engines the privacy policy and the security page name: `Google,Startpage`. Empty: none |
| `PLAYBOOK`, `PLAYBOOK_LEARN` | api | The broker playbook ([playbook.md](playbook.md)). `PLAYBOOK` (default `on`): agents read what is known about each company. `PLAYBOOK_LEARN`: customers' cases add to it, about companies only. Default `on` in cloud, `off` in dev and self. Anything but `on` or `off` is refused at startup |
| `FAMILY_BETA` | api | `1` gives new households as many seats as a plan can have (5) while `BILLING_MODE=beta`. On by default in dev, off in cloud and self |
| `BILLING_MODE` | api | `beta` (default: every account behaves as paid, nothing charged) \| `live` (plans enforced: free accounts get the audit, not removal). Live without the RevenueCat keys: nobody can buy a plan, and an access code gives one. docs/billing.md |
| `REVENUECAT_SECRET_KEY` | api | Secret. RevenueCat secret API key (v1) for the REST reconcile. In cloud with `BILLING_MODE=live`: set it together with the next one, or neither (no store yet) |
| `REVENUECAT_WEBHOOK_AUTH` | api | Secret. Exact `Authorization` header RevenueCat sends to `POST /api/billing/revenuecat`. Unset: the route is 404 |
| `STRIPE_PRODUCTS` | api | Stripe's product or price ids of the yearly plans and their number of people: `prod_abc=1,prod_def=2`. Refused at startup when malformed. docs/billing.md "Stripe" |
| `STRIPE_CHECK_KEY` | api | Secret. Restricted Stripe key (`rk_live_…`) with only "Subscriptions: Read". The health check sees with it whether each web sale was a Managed Payments sale; one that was not closes the web's checkout. In cloud without it the web sells nothing. A full key is refused, and a sandbox key while `BILLING_SANDBOX` is off. docs/billing.md "Who sold it" |
| `BILLING_SANDBOX` | api | `on`: test purchases (a store's sandbox) count as a plan. Default `off` in cloud, `on` in dev and self. docs/billing.md "Test purchases" |
| `BILLING_SANDBOX_ALLOW` | api | Emails or domains whose test purchases count while `BILLING_SANDBOX` is off: the team, testers. The store reviewers' demo account needs no entry |
| `EXPO_PUBLIC_REVENUECAT_IOS_KEY` / `_ANDROID_KEY` / `_WEB_KEY` | app | Public RevenueCat SDK keys per platform. Unset: that platform stays on the beta provider. The web key is the Stripe app's (`strp_…`); a build with a sandbox key (`strp_sb_…`) stops |
| `EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX` | app (web build) | `1`, for a staging build only: a Stripe sandbox key is allowed |
| `WAITLIST_MODE` | api | `on` (default in cloud): no new accounts, `POST /api/waitlist` collects emails \| `off` (default in dev and self): sign-ups open. In cloud, `off` is refused at startup until `COMPANY_POSTAL_ADDRESS` is set, and with `BILLING_MODE=beta`, `MAIL_REDIRECT_TO` or `PEOPLE_SEARCH_AI=on`. docs/deploy.md "Open sign-ups" |
| `WAITLIST_ALLOW` | api | Emails or domains (comma-separated) that may still create an account while `WAITLIST_MODE=on`: the team and testers |
| `ALLOW_OPEN_BETA` | api | `1`: let the hosted API start with `WAITLIST_MODE=off` and `BILLING_MODE=beta`. Without it that pair is refused: every new account would get the paid service free |
| `SITE_ORIGIN` | api | Marketing site origin(s) allowed to call `/api/waitlist`, comma-separated (default `https://sepiaprivacy.com`; plus localhost:4321 outside cloud) |
| `PUBLIC_WAITLIST` | site (build) | `true` (default): sign-up CTAs open the waitlist form, Sign in hidden \| `false`: they link to the app |
| `PUBLIC_PLANS_FOR_SALE` | site (build) | `true`: plans can be bought. Anything else: the site shows the prices, says plans cannot be bought yet, and its plan buttons ask for a code. The deploy workflow sets it from the `REVENUECAT_WEB_KEY` variable, so the site and the app never disagree |
| `PUBLIC_LETTERS_HELD` | site (build) | `true` while the operator holds all letters: the site says that letters have not started yet, wherever it says how fast they go. Set and cleared by hand with the hold (docs/deploy.md "Open sign-ups") |
| `PUBLIC_API_URL` | site (build) | API the waitlist form posts to (default `https://api.sepiaprivacy.com`; `http://localhost:8787` in `astro dev`) |
| `PUBLIC_LEGAL_ENTITY`, `PUBLIC_LEGAL_ADDRESS`, `PUBLIC_LEGAL_EFFECTIVE` | site (build) | The legal entity that runs the hosted service, its postal address (one line) and the day the terms and privacy policy take effect (`YYYY-MM-DD`). Never committed. Empty while `PUBLIC_WAITLIST=true`: the pages say they are not in force yet. With `PUBLIC_WAITLIST=false` the build fails unless all three are set |
| `APP_MIN_VERSION_IOS`, `APP_MIN_VERSION_ANDROID` | api | The oldest app version the API answers, like `1.2.0` (empty: any). Compared with the `x-sepia-app` header the phone apps send; below it every route answers 426 `app_outdated`. Anything that is not a version is refused at startup. `apps/api/src/app-version.ts` |
| `APP_STORE_URL`, `PLAY_STORE_URL` | api | The app's page in each store, behind its "update" button |
| `REVIEW_EMAIL`, `REVIEW_KEY` | api | Secret (the key). The store reviewers' demo account: this address signs in with this key instead of a link, into one account of made-up data that can send nothing and spend nothing (`apps/api/src/review.ts`). Both or neither; the key must come from `pnpm --filter @sepia/api review key`. Refused in self mode. Empty, the default: off, and the account is deleted at the next start. docs/mobile-release.md "Reviewer access" |
| `STORE_CONTACT_FIRST_NAME`, `_LAST_NAME`, `_PHONE`, `_EMAIL` | app (`eas metadata:push`) | Who App Review may call. Read only on the computer that pushes the listing, never committed. `apps/app/store/store.config.js` |
| `EXPO_PUBLIC_AUTH_GOOGLE` | app (web build) | `1`: "Continue with Google". Web only: `app.config.js` refuses it in a store build |
| `APPLE_TEAM_ID`, `ANDROID_CERT_SHA256` | caddy | Which apps may open the app host's links by themselves. Empty or malformed: those two files are 404. docs/deploy.md "The phone apps" |
| `EAS_PROJECT_ID` | app (build) | The Expo project. Without it the app builds, and alerts are not offered. `apps/app/app.config.js` |
| `GOOGLE_SERVICES_JSON` | app (Android build) | Path of Firebase's settings file, which alerts on Android need. Without it Android offers no alerts. `apps/app/app.config.js` |
| `EXPO_PUBLIC_WAITLIST` | app | `true`: /register shows the waitlist without asking the API (otherwise `GET /api/waitlist/status` decides) |
| `LETTERS_PER_DAY` | agent | First letters per customer per day (default 20) |
| `REREQUEST_AFTER_DAYS` | agent | Ask a broker again this many days after it confirmed deletion or its request closed unanswered. `0` (default) is off; `365` is the yearly renewed request. By code, from the fixed `rerequest` letter, counted against `LETTERS_PER_DAY`: one renewed request per broker per period, and one left unanswered is chased like the first (a reminder, and a final notice where a law binds). docs/spend-limits.md |
| `FORMS_PER_DAY` | agent | Broker web forms tried per customer per day, first contacts and retries together (default 5). A failed form is tried again after 1, 3 and 7 days. Then, where the broker takes email and has the request, the request goes on by letter; otherwise it goes to the operator's list (`pnpm --filter @sepia/api removals stuck`). "No form here" and "wants something we do not give" stop after two rounds. Our own outages are not counted: they are tried again after 15 minutes, 1 hour, 4 hours and then once a day (a browser service that was only full: an hour at most), and meanwhile no other browser job starts for that customer |
| `SPEND_CAP_MONTH_USD` / `SPEND_CAP_YEAR_USD` | agent, api | Model dollars per profile in any 30 days / 365 days (default 15 / 60; 0 = off). Over a cap no model call or browser run starts for that profile; letters and deadlines continue. docs/spend-limits.md "Caps" |
| `SPEND_CAP_ADDED_MONTH_USD` / `SPEND_CAP_ADDED_YEAR_USD` | agent, api | What each person added to a plan adds, in any 30 days / 365 days, to the limit on model dollars that the plan's people share (default 15 / 50). That limit is the two caps above for the first person and these for each one more. Each person's own two caps hold inside it, and half of an equal share is kept for each. Never applies to a plan for one person or with `MODE=self`. docs/spend-limits.md "People on one plan share one limit" |
| `SPEND_CAP_SCAN_SHARE` | agent, api | The most of every cap (a person's, a plan's and the service's day) that people-search scans may use (default 0.3; 0 to 1). The rest is only for reading replies, web forms, opt-outs and confirmation links. A site searched before also waits for the money that removal work needs. docs/spend-limits.md "Removal goes before searching" |
| `SPEND_CAP_GLOBAL_DAY_USD` | agent, api | Model dollars for every profile together per UTC day (default 20; 0 = off). Over it all AI work waits for tomorrow and the API logs an error |
| `BROWSER_STEP_COST_USD` | api | Dollars counted per model step for a browser run that reports no cost (default 0.01). Those ledger rows are marked `estimated` |
| `AGENT_MAX_COST_USD` / `AGENT_EARLY_STOPS_PER_DAY` | agent | Model dollars for one agent turn (default 0.25); turns cut short in 24 hours before retries wait for the daily check (default 4) |
| `PEOPLE_SEARCH_AI` | api | Who gets model-driven scans: `paid` (default: a bought plan, also during the beta, or self-hosted with a key), `on`, `off`. Everyone else gets the free audit: plain code on the sites marked `plainSearch`, no model calls. So does every scan with `AUDIT_ONLY`, or while the browser service has no model |
| `NAME_CHANGES_PER_90_DAYS` | api | How often a profile's legal name may be changed in 90 days (default 2). Stops an account being used to look up one name after another |
| `EXPO_PUBLIC_API_URL` | app | API base URL the Expo app calls |
| `EXPO_PUBLIC_MODE` | app | Mirrors `MODE` so the app skips sign-in in `self` |

## Package entry points (names the integration relies on)

- `@sepia/mail`: `export function createMailDriver(env: NodeJS.ProcessEnv): MailDriver`
- `@sepia/agent`: `export function applyTransition(ctx, transition)` (sends a transition's letters first and saves the
  request only when they have gone)
- `@sepia/agent`: `export function createAgentRunner(deps: { store: Store; mail: MailDriver; browser: BrowserClient; env: NodeJS.ProcessEnv; removal?: (profileId: string) => Promise<boolean>; plan?: (profileId: string) => Promise<{ removal: boolean; period: 'monthly' | 'yearly' | null }>; held?: () => Promise<boolean>; lettersWait?: () => Promise<boolean>; log?: { error(msg: string, fields?: Record<string, unknown>): void } }): AgentRunner`
  (`removal`: the API's billing check; without a plan every tool that sends refuses and replies are only filed.
  `plan`: the same with how the plan is paid; it wins when both are given. Only yearly plans are sold. A monthly
  period that arrives anyway works at a slower pace: docs/billing.md "Monthly plans are not sold"
  `held`: the operator's hold on outgoing work, asked before every step. `lettersWait`: letters alone wait (the email plan).
  `log`: where an error that must not stop a turn is reported, such as a spend-ledger write that failed.)
  and `export function checkBudget(store, caps, profileId, now)` (the spend caps, docs/spend-limits.md) and
  `checkScanBudget(...)` (the same for a search, with the scans' share of each cap, and what `removalWaitingUsd` sets aside when
  the site was searched before). Both take the household that shares a limit (`apps/api/src/billing.ts` `sharedLimitOf`; the
  runner asks its dep `shared`)
  and `export function createBrowserClient(env: NodeJS.ProcessEnv): BrowserClient`
  and `export function createRemovalWork(deps): RemovalWork` (one step of a removal at a time, for the workers of a case: `optOut`,
  `confirmLink`, `firstLetter`; each asks its `begin` for a key right before anything goes out)
  and `export function applyEffects(...)` (deterministic executor of `core` transition effects)
- `@sepia/db`: `export function createDb(url: string)`, `export function createStore(db): Store`, `export { schema }`
- `apps/api`: `pnpm --filter @sepia/api start` runs `tsx src/main.ts` on port 8787; `pnpm --filter @sepia/api migrate` applies migrations
- `services/browser`: `uv run uvicorn app.main:app --port 8790`; `POST /fill`, `GET /fill/{jobKey}`, `POST /search`, `POST /page` (one listing's own page, as proof), `POST /check`, `GET /health`
- `apps/api`: `pnpm --filter @sepia/api removals [all] [--days N] | stuck | screenshot <ref> <file> | retry <broker id | ref> | senders | approve <broker id> <domain> | reject <broker id> <domain>`
  (operator only: the weekly report of cost per customer and per kind, who a spend cap stopped, failures by reason
  and what is stuck by state and age; then all time, what is failing per broker and people-search per site (searches
  by outcome, opt-outs and why they failed, listings stuck); the stuck list with reasons, a stuck run's screenshot,
  re-queueing after a fix; and the sender domains waiting for a decision)
- `apps/api`: `pnpm --filter @sepia/api people-search mode|scan <email or profile id> ... | retry <site id>` (operator only; `retry` puts every opt-out Sepia gave up on for that site back to work after a fix)
- `apps/api`: `pnpm --filter @sepia/api marketing preview|test|send|segments|status ...` (operator only, docs/marketing.md)
- `@sepia/mail`: `export function createMarketingSender(env, deps?): MarketingSender` (opt-in product email on its own
  Postmark broadcast stream and domain; refuses the letters' or notify streams and domains)
- `@sepia/db`: `export function createPlaybookStore(db, options): PlaybookStore` (the one gate to what is known about companies, [playbook.md](playbook.md));
  the API has it as `deps.playbook`. `@sepia/contracts` `playbookText(entry)` is an entry as text for a prompt
- `services/browser` `POST /fill` takes `recipes` and `company` and answers with `recipe` and `recipeRuns` (`packages/contracts/src/form-recipe.ts`, `app/recipe.py`; both sides
  test with `services/browser/tests/recipe_example.json`)
- `apps/api`: `pnpm --filter @sepia/api playbook sync|waiting|show|history|approve|decline|approaches|recipes|erase|add|import|export ...` (operator only)
- `apps/api`: `pnpm --filter @sepia/api waitlist count|list [n]|export <file.csv>|invite <n>|remove <email>` (operator only)
- `apps/api`: `pnpm --filter @sepia/api codes create --people N --uses N --days D [--label TEXT] [--code WORD] [--until DAY] | list | disable <code id> | revoke <code id>`
  (operator only: access codes, docs/billing.md "Access codes")
- `apps/api`: `pnpm --filter @sepia/api ops status|check|hold-letters on [reason]|hold-letters off|investigator stop [reason]|investigator start|retention|tombstones|redo-deletions <file>|encrypt-existing|web-sales [open]|clear-stop <profile id>`
  (operator only, docs/deploy.md "When something is wrong" and "Restore a backup")
- `apps/api`: `pnpm --filter @sepia/api store-check` (operator only: reads the RevenueCat project and asks our webhook, docs/billing.md
  "The way to live"); `pnpm --filter @sepia/api local-stack --store` (a stand-in for RevenueCat, apps/app/storekit/README.md)
- `apps/api`: `pnpm --filter @sepia/api app-scenes [folder] [scene …]` (developers: builds a made-up account for every state of the signed-in app on a local
  Postgres and writes what the API answers to `apps/app/src/api/scenes`, for the app's mock. Run it after changing a sentence or a shape there)
- `apps/api`: `pnpm --filter @sepia/api review key|status|reset` (operator only: the store reviewers' demo account)
- `deploy/backup`: `backup.sh`, `restore.sh <s3://… | file>`, `restore-drill.sh`; `scripts/restore-drill.sh` runs the drill locally,
  `scripts/check-compose.sh` checks the compose files keep secrets from the browser
- `apps/api`: `pnpm --filter @sepia/api updates preview <email|id> [--at TIME] | render <email|id> <folder> | samples <folder>|--mailpit | status`
  (operator only, a dry run: what one account would get now and why not, every message its numbers can fill, every
  email there is with made-up numbers and people; docs/customer-updates.md)
- `apps/api`: email to customers. Updates about the work (`src/notices.ts` decides, `notice-facts.ts` counts,
  `notice-words.ts` writes, `notice-email.ts` lays out, `notice-picture.ts` draws; job `updates-tick`, every 10 minutes) and account email (signing in,
  security, plans: words in `account-words.ts`, `accountMail` in `notice-email.ts`) go from `NOTIFY_DOMAIN` through the same `MailDriver`. Only these may
  carry HTML: a letter to a broker is plain text, and the drivers refuse anything else. The daily `account-tick` job
  deletes dependents removed 30 days ago and sweeps rows left under deleted profiles
- `apps/app`: Expo (expo-router) for iOS, Android and web; `pnpm --filter @sepia/app web` / `ios` / `android`; `expo export -p web` builds the static web app

## Rules

- This repository is public. What the hosted service costs to run, earns or plans stays out of it: files, comments, tests, commit
  messages and pull requests. Defaults here are for whoever runs Sepia themselves.
- TypeScript strict, ESM, Node 22, pnpm 10. Exact dependency versions, each published at least two weeks ago.
- `packages/core` (law table, letters, state machine), the data in `packages/broker-data` and `packages/contracts`
  are what everything else relies on. Change them in a pull request of their own, with a source for every changed
  fact (CONTRIBUTING.md), and say in the description which contract changed.
- Letters are only ever produced by `@sepia/core` `letter()`. Models never write legal text.
- Never upload or request identity documents. Never open links from mail unless `core.linkAllowed()` says so.
- A sentence the API writes for the signed-in app (`news.ts`, `asks.ts`, `stories.ts`, `information.ts`) holds no date, and claims a page is gone only with the look that showed
  it. `signed-in-scenes.test.ts` reads them all in every state.
- Every action that changes a request goes through `core.transition()` and writes an `events` row. A transition that
  sends a letter is carried out with `applyTransition()`, so a failed send is never recorded as sent.
- A law row in `packages/core/src/laws.ts` is `verified: true` only when a lawyer checked it (`verifiedBy`,
  `verifiedAt`). Letters state a duty or quote a section only under a verified row.
- Every answer a card offers has an effect in `apps/api/src/answers.ts`. Do not add a button that does nothing.
- An event's `kind` is readable in the database (the operator's counts use it); its `summary` and `data` are encrypted.
  Never put personal data in a kind. An event whose data names another profile's id must be listed in
  `PROFILE_LINK_EVENTS` (packages/db/src/store.ts), so account deletion can remove the id.
- Error-level log messages are fixed strings (details go in fields): the health check counts them by message and may
  put the message in an alert email.
- Do not add anything that solves, evades or works around CAPTCHAs, human checks or bot detection: no solvers, no
  stealth, no fingerprint changes, no proxies.
- No real personal data, names, mailboxes, IP addresses or cloud account ids in the repo. Tests use `example.com`,
  `example.org` and made-up people, and never call a real broker, mail provider or model provider.
- What is learned about a company goes through `deps.playbook` and no other way. Nothing about a person may enter it: a new kind of fact
  gets a fixed shape, a check in `packages/core/src/playbook.ts` and a test that attacks it.
- A recipe of a form names values and never holds one. A replay acts only through `GuardedTools.act`, so a new guard there holds for it too.
- Every environment variable the code reads is in `.env.example` with a one-line explanation.
- Commit messages say what changed and why, in plain words.

## The look of customer email

Email is part of the brand from the first one, the sign-in link included. Somebody who came from sepiaprivacy.com must know at a
glance that it is the same company. Read the site before drawing anything: `apps/site/src/pages/index.astro`, its components and
styles, and the tokens in `packages/brand`. What makes it Sepia:

- **Ink against paper.** A hard edge between the near-black ink field and the warm paper field, never a pale card floating on grey.
- **Type is the picture.** Records, request numbers, dates and legal phrases set in the mono face are the artwork: the globe of records,
  the wall of legal text, letters that break into pixels. In email that is a still drawing made from the same material, sent inside the
  message (never loaded from a server), with real text beside it, so the email is complete without it.
- **A large, short, centered headline in two tones**, ink and grey: "Disappear. Let Sepia do the paperwork."
- **Few things, a lot of room.** One idea, one proof, one button in the site's button style. Mono capitals only for buttons and data.
- **The line logo**, never the drawn mascot. No small label above a headline, no colored dots in buttons, no stock icons, no emoji.
- **The art shows progress.** Records in the drawing are struck out or gone in the same share as the person's own numbers, so the picture
  of month three is not the picture of day one. It must never show more than the data does, and never a real person's details.

Every email follows this: sign-in, confirmation, invitations, security and billing too, not only the progress ones.
