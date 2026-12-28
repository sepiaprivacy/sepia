"""Settings, read once from the environment (see docs/CONVENTIONS.md and services/browser/README.md)."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from urllib.parse import urlparse

# Browser Use phones home by default (anonymous telemetry, cloud sync). Customers' personal data passes through this
# service, so both are forced off before browser_use is imported anywhere. These are set here because every module that
# imports browser_use imports this one first.
os.environ['ANONYMIZED_TELEMETRY'] = 'false'
os.environ['BROWSER_USE_CLOUD_SYNC'] = 'false'
os.environ.setdefault('BROWSER_USE_VERSION_CHECK', 'false')
os.environ.setdefault('BROWSER_USE_CLOUD_HINTS', 'false')
# No extra "ping" request to the model provider at agent start.
os.environ.setdefault('SKIP_LLM_API_KEY_VERIFICATION', 'true')
# Ad-block and cookie extensions are downloaded at runtime by default; we don't want that (and uBlock can hide CAPTCHA
# widgets).
os.environ.setdefault('BROWSER_USE_DISABLE_EXTENSIONS', '1')
# At INFO, Browser Use logs the whole task and every typed value: customers' personal data. Opt in with
# BROWSER_USE_LOGGING_LEVEL=info when debugging locally.
os.environ.setdefault('BROWSER_USE_LOGGING_LEVEL', 'warning')

OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
DEFAULT_MODEL = 'openai/gpt-6.1-terra'
# The names a caller may use for this service (the Host header, port ignored): this computer, the compose service
# name, and the name a container uses for the computer it runs on. A web page that points its own domain at
# 127.0.0.1 (DNS rebinding) arrives with that domain as Host and is refused. BROWSER_ALLOWED_HOSTS adds names.
DEFAULT_ALLOWED_HOSTS = ('localhost', '127.0.0.1', 'browser', 'host.docker.internal')

# Where the browser runs. `local` starts Playwright's Chromium in the container; `agentcore` starts an Amazon
# Bedrock AgentCore Browser session; `own` starts a browser already installed on this computer, in a visible window
# and a Sepia-only profile, so the person can pass a human check; `cdp` connects to any hosted browser that hands out
# a Chrome DevTools websocket address. Anything else is a configuration error and stops the service at startup.
PROVIDERS = ('local', 'agentcore', 'own', 'cdp')
DEFAULT_AGENTCORE_BROWSER_ID = 'aws.browser.v1'
DEFAULT_AGENTCORE_REGION = 'us-east-1'
# The `own` profile is Sepia's own: never the person's normal Chrome/Brave/Edge profile, never their logins or tabs.
DEFAULT_OWN_PROFILE_DIR = '~/.sepia/browser-profile'
# How long `wait_for_person` waits for the person to pass a human check before the job gives up with captcha_failed.
DEFAULT_PERSON_WAIT_SECONDS = 180


def _bool(name: str, default: bool) -> bool:
	raw = os.getenv(name)
	if raw is None or raw.strip() == '':
		return default
	return raw.strip().lower() in ('1', 'true', 'yes', 'on')


def _int(name: str, default: int) -> int:
	raw = os.getenv(name)
	return int(raw) if raw and raw.strip() else default


def _float(name: str, default: float) -> float:
	raw = os.getenv(name)
	return float(raw) if raw and raw.strip() else default


@dataclass(frozen=True)
class Settings:
	openrouter_api_key: str | None
	model: str
	headless: bool
	concurrency: int
	queue_max: int
	max_steps: int
	executable_path: str | None
	coordinate_clicks: bool
	block_private: bool = False
	allowed_hosts: tuple[str, ...] = ()
	provider: str = 'local'
	agentcore_browser_id: str = DEFAULT_AGENTCORE_BROWSER_ID
	agentcore_region: str = DEFAULT_AGENTCORE_REGION
	own_profile_dir: str | None = None
	person_wait_seconds: int = DEFAULT_PERSON_WAIT_SECONDS
	# Browsers a search may start with instead when the first one does not start. Never after a site has answered.
	search_fallbacks: tuple[str, ...] = ()
	cdp_url: str | None = None
	cdp_headers: dict[str, str] | None = None
	# Which model providers may serve a request (see provider_preferences below).
	openrouter_zdr: bool = True
	openrouter_providers: tuple[str, ...] = ()
	# Model spend one job may reach before it is stopped (US dollars; 0 = no ceiling).
	max_cost_usd: float = 0.5
	# Prompt plus completion tokens one job may use (0 = no ceiling). The stop that works when no cost is reported.
	max_tokens: int = 1_000_000
	# Longest a job may wait for a free browser before it is turned away, unstarted, with 503.
	queue_wait_seconds: int = 120
	# MODEL_BASE_URL: an OpenAI-compatible server to use instead of OpenRouter (Ollama, LM Studio, llama.cpp, ...), so a
	# self-hoster can keep page images and typed values on their own computer. MODEL_API_KEY only if it wants a key.
	model_base_url: str | None = None
	model_api_key: str | None = None

	def model_problem(self, model: str) -> str | None:
		"""Why a job that needs the model cannot run, in words the person can act on; None when it can."""
		if self.model_base_url:
			# The default model id is an OpenRouter id; another server knows only its own names.
			return None if model else 'BROWSER_MODEL is not set: with MODEL_BASE_URL, name a vision model your endpoint serves.'
		return None if self.openrouter_api_key else 'OPENROUTER_API_KEY is not set on the browser service.'

	def __post_init__(self) -> None:
		if self.provider not in PROVIDERS:
			raise ValueError(f'BROWSER_PROVIDER must be one of {PROVIDERS}, not {self.provider!r}')
		for name in self.search_fallbacks:
			if name not in PROVIDERS:
				raise ValueError(f'BROWSER_SEARCH_FALLBACKS may only name {PROVIDERS}, not {name!r}')
		if self.cdp_headers is not None and not all(isinstance(k, str) and isinstance(v, str) for k, v in self.cdp_headers.items()):
			raise ValueError('BROWSER_CDP_HEADERS must map header names to string values.')
		if 'cdp' in (self.provider, *self.search_fallbacks):
			self._check_cdp_url()
		if self.model_base_url is not None and urlparse(self.model_base_url).scheme not in ('http', 'https'):
			raise ValueError('MODEL_BASE_URL must be a full address such as http://localhost:11434/v1')

	def _check_cdp_url(self) -> None:
		"""A `cdp` address must be a secure websocket; `ws://` is allowed only for a browser on this machine. The
		value itself is never echoed into the error: it usually carries an API key."""
		url = (self.cdp_url or '').strip()
		if not url:
			raise ValueError('BROWSER_CDP_URL must be set for BROWSER_PROVIDER=cdp')
		parsed = urlparse(url)
		localhost = (parsed.hostname or '').lower() in ('localhost', '127.0.0.1', '::1')
		if not parsed.hostname or parsed.scheme not in ('wss', 'ws') or (parsed.scheme == 'ws' and not localhost):
			raise ValueError('BROWSER_CDP_URL must be a wss:// address (ws:// is allowed only for localhost)')

	def secret_values(self) -> tuple[str, ...]:
		"""The CDP address and header values, which hold an API key. Never log or surface these."""
		out: list[str] = [self.cdp_url] if self.cdp_url else []
		if self.cdp_headers:
			out.extend(self.cdp_headers.values())
		return tuple(v for v in out if v)

	@classmethod
	def from_env(cls) -> Settings:
		model_base_url = (os.getenv('MODEL_BASE_URL') or '').strip().rstrip('/') or None
		return cls(
			openrouter_api_key=os.getenv('OPENROUTER_API_KEY') or None,
			model=os.getenv('BROWSER_MODEL') or ('' if model_base_url else DEFAULT_MODEL),
			model_base_url=model_base_url,
			model_api_key=os.getenv('MODEL_API_KEY') or None,
			headless=_bool('BROWSER_HEADLESS', True),
			concurrency=max(1, _int('BROWSER_CONCURRENCY', 2)),
			queue_max=max(0, _int('BROWSER_QUEUE_MAX', 20)),
			max_steps=max(5, _int('BROWSER_MAX_STEPS', 40)),
			executable_path=os.getenv('BROWSER_EXECUTABLE_PATH') or None,
			coordinate_clicks=_bool('BROWSER_COORDINATE_CLICKS', True),
			# On wherever real people's requests run (self, cloud), unless set. Off in dev, where the fixtures are local.
			block_private=_bool('BROWSER_BLOCK_PRIVATE', (os.getenv('MODE') or '').strip().lower() in ('self', 'cloud')),
			allowed_hosts=tuple(h.strip().lower() for h in os.getenv('BROWSER_ALLOWED_HOSTS', '').split(',') if h.strip()),
			provider=(os.getenv('BROWSER_PROVIDER') or 'local').strip().lower(),
			agentcore_browser_id=os.getenv('AGENTCORE_BROWSER_ID') or DEFAULT_AGENTCORE_BROWSER_ID,
			agentcore_region=os.getenv('AGENTCORE_REGION') or DEFAULT_AGENTCORE_REGION,
			own_profile_dir=os.getenv('BROWSER_OWN_PROFILE_DIR') or None,
			person_wait_seconds=max(10, _int('BROWSER_PERSON_WAIT_SECONDS', DEFAULT_PERSON_WAIT_SECONDS)),
			search_fallbacks=tuple(n.strip().lower() for n in os.getenv('BROWSER_SEARCH_FALLBACKS', '').split(',') if n.strip()),
			cdp_url=os.getenv('BROWSER_CDP_URL') or None,
			cdp_headers=_cdp_headers(os.getenv('BROWSER_CDP_HEADERS')),
			openrouter_zdr=(os.getenv('OPENROUTER_ZDR') or '').strip().lower() not in ('off', '0', 'false', 'no'),
			openrouter_providers=tuple(p.strip().lower() for p in os.getenv('OPENROUTER_PROVIDERS', '').split(',') if p.strip()),
			max_cost_usd=max(0.0, _float('BROWSER_MAX_COST_USD', 0.5)),
			max_tokens=max(0, _int('BROWSER_MAX_TOKENS', 1_000_000)),
			queue_wait_seconds=max(0, _int('BROWSER_QUEUE_WAIT_SECONDS', 120)),
		)


def _cdp_headers(raw: str | None) -> dict[str, str] | None:
	"""Parse BROWSER_CDP_HEADERS as a JSON object. Errors never echo the value: it holds an API key."""
	if raw is None or not raw.strip():
		return None
	try:
		parsed = json.loads(raw)
	except ValueError:
		raise ValueError('BROWSER_CDP_HEADERS must be a JSON object of header name to value.') from None
	if not isinstance(parsed, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in parsed.items()):
		raise ValueError('BROWSER_CDP_HEADERS must be a JSON object of header name to value.')
	return parsed


def provider_preferences(settings: Settings) -> dict[str, object]:
	"""The `provider` object sent with every OpenRouter request. Customer details and page screenshots are in these
	prompts, so:
	  data_collection: 'deny'   never a provider that stores prompts beyond the request or may train on them
	  zdr: True                 only zero-data-retention endpoints (OPENROUTER_ZDR=off drops this one line, for a
	                            model with no such endpoint; data collection cannot be allowed)
	  only: [...]               OPENROUTER_PROVIDERS, a comma-separated allow-list of provider slugs
	When no provider meets them OpenRouter refuses the request and the job fails; it never falls back to a provider
	outside these rules. The agent harness sends the same object (packages/agent/src/harness.ts).
	Fields: https://openrouter.ai/docs/guides/routing/provider-selection (read 2026-12-22)."""
	prefs: dict[str, object] = {'data_collection': 'deny'}
	if settings.openrouter_zdr:
		prefs['zdr'] = True
	if settings.openrouter_providers:
		prefs['only'] = list(settings.openrouter_providers)
	return prefs


def redact(text: str, settings: Settings | None) -> str:
	"""Replace the CDP address and header values anywhere in `text` with `[redacted]`."""
	if settings is None:
		return text
	for secret in settings.secret_values():
		text = text.replace(secret, '[redacted]')
	return text
