"""Where the browser runs: a local Chromium (default) or a hosted Amazon Bedrock AgentCore Browser.

Both providers satisfy one small interface: `open` returns a `BrowserSession` the agent can `start()`, `close` tears
it down. `local` is exactly the session `agent.py` built before; `agentcore` starts a session on AWS, signs the
automation-stream websocket with SigV4 and connects Browser Use to it. boto3 is imported only when `agentcore` is
actually chosen, so the local service never needs AWS credentials."""

from __future__ import annotations

import asyncio
import logging
import uuid
from pathlib import Path
from typing import Any, Protocol

from browser_use import BrowserProfile, BrowserSession

from .config import Settings

log = logging.getLogger('sepia.browser.providers')

# The viewport both providers ask for; kept identical to the old local profile.
VIEWPORT = {'width': 1280, 'height': 900}
# SigV4-signed websocket URLs are short-lived; the session needs to outlive the CDP handshake and the job.
_SIGNATURE_SECONDS = 300


class ProviderError(RuntimeError):
	pass


class BrowserProvider(Protocol):
	"""One per job. `open` starts (or connects to) the browser; `close` always tears it down."""

	async def open(self, workdir: Path, allowed: list[str], timeout_seconds: int) -> BrowserSession: ...

	async def close(self) -> None: ...


def make_provider(settings: Settings) -> BrowserProvider:
	"""The provider named by `BROWSER_PROVIDER`. Settings already rejected anything else at startup."""
	if settings.provider == 'local':
		return LocalBrowserProvider(settings)
	if settings.provider == 'agentcore':
		return AgentCoreBrowserProvider(settings)
	raise ProviderError(f'unknown BROWSER_PROVIDER {settings.provider!r}')


def _profile_kwargs(workdir: Path, allowed: list[str]) -> dict[str, Any]:
	"""The security-relevant parts of the profile, shared by both providers: fresh per-job storage, downloads off,
	Browser Use's allowed-domain watchdog, no runtime-downloaded extensions, no cloud CAPTCHA solver."""
	return dict(
		user_data_dir=str(workdir / 'profile'),
		downloads_path=str(workdir / 'downloads'),
		accept_downloads=False,
		auto_download_pdfs=False,
		allowed_domains=allowed,
		enable_default_extensions=False,
		captcha_solver=False,  # that watchdog only waits on Browser Use Cloud's solver; we use none
		keep_alive=True,  # we close it ourselves after taking the evidence screenshot
		window_size=dict(VIEWPORT),
		viewport=dict(VIEWPORT),
	)


class LocalBrowserProvider:
	"""The browser the service has always started: Playwright's Chromium in a fresh per-job profile."""

	def __init__(self, settings: Settings):
		self._settings = settings
		self._session: BrowserSession | None = None

	async def open(self, workdir: Path, allowed: list[str], timeout_seconds: int) -> BrowserSession:
		profile = BrowserProfile(
			headless=self._settings.headless,
			executable_path=self._settings.executable_path,
			**_profile_kwargs(workdir, allowed),
		)
		self._session = BrowserSession(browser_profile=profile)
		return self._session

	async def close(self) -> None:
		session, self._session = self._session, None
		if session is not None:
			await session.kill()


class AgentCoreBrowserProvider:
	"""Amazon Bedrock AgentCore Browser: a remote session behind a SigV4-signed CDP websocket.

	`start_browser_session` returns the automation stream's `streamEndpoint`; SigV4 signs that websocket URL (service
	`bedrock-agentcore`) and Browser Use connects to it as a remote browser. The session id is remembered as soon as it
	exists, so `close` can stop the remote session even when signing failed or the job errored or timed out."""

	def __init__(self, settings: Settings, *, client: Any | None = None, credentials: Any | None = None):
		self._settings = settings
		self._client = client
		self._credentials = credentials
		self._session: BrowserSession | None = None
		self._session_id: str | None = None
		self._browser_id = settings.agentcore_browser_id

	async def open(self, workdir: Path, allowed: list[str], timeout_seconds: int) -> BrowserSession:
		client, credentials = await asyncio.to_thread(self._connect)
		self._client = client  # close() needs it to stop the remote session
		response = await asyncio.to_thread(
			client.start_browser_session,
			browserIdentifier=self._browser_id,
			name=f'sepia-{uuid.uuid4().hex[:12]}',
			# The browser must outlive the job; keep within AgentCore's 60s..8h range.
			sessionTimeoutSeconds=max(60, min(28800, timeout_seconds + 60)),
			viewPort=dict(VIEWPORT),
		)
		self._session_id = response['sessionId']
		endpoint = response['streams']['automationStream']['streamEndpoint']
		try:
			cdp_url, headers = await asyncio.to_thread(_sign_websocket_url, endpoint, credentials, self._settings.agentcore_region)
		except Exception:
			# The session is running already; stop it before surfacing the error.
			await self.close()
			raise
		profile = BrowserProfile(cdp_url=cdp_url, headers=headers, is_local=False, **_profile_kwargs(workdir, allowed))
		self._session = BrowserSession(browser_profile=profile)
		return self._session

	async def close(self) -> None:
		# Stop the remote session first: it must happen even if tearing down the local CDP client fails or hangs.
		session_id, self._session_id = self._session_id, None
		if session_id is not None and self._client is not None:
			try:
				await asyncio.to_thread(self._client.stop_browser_session, browserIdentifier=self._browser_id, sessionId=session_id)
			except Exception:
				log.warning('could not stop the AgentCore browser session', exc_info=True)
		session, self._session = self._session, None
		if session is not None:
			try:
				await session.kill()
			except Exception:
				log.warning('could not close the local CDP client', exc_info=True)

	def _connect(self) -> tuple[Any, Any]:
		client, credentials = self._client, self._credentials
		if client is None or credentials is None:
			import boto3  # only when agentcore is chosen: the local provider never needs AWS

			session = boto3.Session(region_name=self._settings.agentcore_region)
			client = client or session.client('bedrock-agentcore')
			credentials = credentials or session.get_credentials()
			if credentials is None:
				raise ProviderError('no AWS credentials for the AgentCore browser')
		return client, credentials


def _sign_websocket_url(url: str, credentials: Any, region: str) -> tuple[str, dict[str, str]]:
	"""SigV4-sign the automation-stream websocket URL (service `bedrock-agentcore`) and return it with its headers."""
	from botocore.auth import SigV4QueryAuth
	from botocore.awsrequest import AWSRequest

	request = AWSRequest(method='GET', url=url)
	SigV4QueryAuth(credentials, 'bedrock-agentcore', region, expires=_SIGNATURE_SECONDS).add_auth(request)
	return request.url, dict(request.headers)
