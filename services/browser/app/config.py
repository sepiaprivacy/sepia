"""Settings, read once from the environment (see docs/CONVENTIONS.md and services/browser/README.md)."""

from __future__ import annotations

import os
from dataclasses import dataclass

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

# Where the browser runs. `local` starts Playwright's Chromium in the container; `agentcore` starts an Amazon
# Bedrock AgentCore Browser session; `own` starts a browser already installed on this computer, in a visible window
# and a Sepia-only profile, so the person can pass a human check. Anything else is a configuration error and stops the
# service at startup.
PROVIDERS = ('local', 'agentcore', 'own')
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
	captcha_attempts: int
	block_private: bool = False
	provider: str = 'local'
	agentcore_browser_id: str = DEFAULT_AGENTCORE_BROWSER_ID
	agentcore_region: str = DEFAULT_AGENTCORE_REGION
	own_profile_dir: str | None = None
	person_wait_seconds: int = DEFAULT_PERSON_WAIT_SECONDS

	def __post_init__(self) -> None:
		if self.provider not in PROVIDERS:
			raise ValueError(f'BROWSER_PROVIDER must be one of {PROVIDERS}, not {self.provider!r}')

	@classmethod
	def from_env(cls) -> Settings:
		return cls(
			openrouter_api_key=os.getenv('OPENROUTER_API_KEY') or None,
			model=os.getenv('BROWSER_MODEL') or DEFAULT_MODEL,
			headless=_bool('BROWSER_HEADLESS', True),
			concurrency=max(1, _int('BROWSER_CONCURRENCY', 2)),
			queue_max=max(0, _int('BROWSER_QUEUE_MAX', 20)),
			max_steps=max(5, _int('BROWSER_MAX_STEPS', 40)),
			executable_path=os.getenv('BROWSER_EXECUTABLE_PATH') or None,
			coordinate_clicks=_bool('BROWSER_COORDINATE_CLICKS', True),
			captcha_attempts=max(1, _int('BROWSER_CAPTCHA_ATTEMPTS', 3)),
			block_private=_bool('BROWSER_BLOCK_PRIVATE', False),
			provider=(os.getenv('BROWSER_PROVIDER') or 'local').strip().lower(),
			agentcore_browser_id=os.getenv('AGENTCORE_BROWSER_ID') or DEFAULT_AGENTCORE_BROWSER_ID,
			agentcore_region=os.getenv('AGENTCORE_REGION') or DEFAULT_AGENTCORE_REGION,
			own_profile_dir=os.getenv('BROWSER_OWN_PROFILE_DIR') or None,
			person_wait_seconds=max(10, _int('BROWSER_PERSON_WAIT_SECONDS', DEFAULT_PERSON_WAIT_SECONDS)),
		)
