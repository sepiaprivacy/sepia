"""Where the browser runs: a local Chromium (default), a hosted Amazon Bedrock AgentCore Browser, a browser installed
on this computer (`own`), or any hosted browser that gives out a Chrome DevTools websocket address (`cdp`).

All providers satisfy one small interface: `open` returns a `BrowserSession` the agent can `start()`, `close` tears it
down. `local` is exactly the session `agent.py` built before; `agentcore` starts a session on AWS, signs the
automation-stream websocket with SigV4 and connects Browser Use to it; `own` drives the person's installed browser in a
visible window and Sepia's own profile; `cdp` connects straight to a remote CDP endpoint. boto3 is imported only when
`agentcore` is actually chosen, so the local service never needs AWS credentials."""

from __future__ import annotations

import asyncio
import logging
import os
import platform
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Callable, Protocol

from browser_use import BrowserProfile, BrowserSession

from .models import CloudCredentials
from .config import DEFAULT_OWN_PROFILE_DIR, Settings

log = logging.getLogger('sepia.browser.providers')

# The viewport both providers ask for; kept identical to the old local profile.
VIEWPORT = {'width': 1280, 'height': 900}
# SigV4-signed websocket URLs are short-lived; the session needs to outlive the CDP handshake and the job.
_SIGNATURE_SECONDS = 300
# The `own` profile is one resource: only one job may drive it at a time. A module-level lock serializes every job in
# the process, whichever provider instance (one per job) asks for it.
_OWN_LOCK = asyncio.Lock()


class ProviderError(RuntimeError):
	pass


class BrowserProvider(Protocol):
	"""One per job. `open` starts (or connects to) the browser; `close` always tears it down."""

	async def open(self, workdir: Path, allowed: list[str], timeout_seconds: int) -> BrowserSession: ...

	async def close(self) -> None: ...


def make_provider(settings: Settings, cloud_credentials: CloudCredentials | None = None) -> BrowserProvider:
	"""The provider named by `BROWSER_PROVIDER`. Settings already rejected anything else at startup."""
	if settings.provider == 'local':
		return LocalBrowserProvider(settings)
	if settings.provider == 'agentcore':
		return AgentCoreBrowserProvider(settings, job_credentials=cloud_credentials)
	if settings.provider == 'own':
		return OwnBrowserProvider(settings)
	if settings.provider == 'cdp':
		return CdpBrowserProvider(settings)
	raise ProviderError(f'unknown BROWSER_PROVIDER {settings.provider!r}')


def _profile_kwargs(workdir: Path, allowed: list[str]) -> dict[str, Any]:
	"""The security-relevant parts of the profile, shared by all providers: fresh per-job storage, downloads off,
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


# `own` discovery order. BrowserOS first (that is the point of this provider), then the browsers most people have.
# Each entry is (browser, [paths]); the paths are tried in the order given, so a user install beats a system one only
# where the list says so. The relative macOS paths are resolved against `~/Applications` and `/Applications`.
_MAC_BROWSERS: tuple[tuple[str, tuple[str, ...]], ...] = (
	('BrowserOS neo', ('BrowserOS neo.app/Contents/MacOS/BrowserOS neo',)),
	('BrowserOS', ('BrowserOS.app/Contents/MacOS/BrowserOS',)),
	('Google Chrome', ('Google Chrome.app/Contents/MacOS/Google Chrome',)),
	('Brave', ('Brave Browser.app/Contents/MacOS/Brave Browser',)),
	('Microsoft Edge', ('Microsoft Edge.app/Contents/MacOS/Microsoft Edge',)),
)


def _mac_candidates(home: Path) -> list[str]:
	out: list[str] = []
	for _, relatives in _MAC_BROWSERS:
		for relative in relatives:
			for root in (home / 'Applications', Path('/Applications')):
				out.append(str(root / relative))
	return out


def _windows_candidates(env: Mapping[str, str]) -> list[str]:
	local = env.get('LOCALAPPDATA', '')
	program_files = env.get('PROGRAMFILES', r'C:\Program Files')
	program_files_x86 = env.get('PROGRAMFILES(X86)', r'C:\Program Files (x86)')
	# (browser, [roots and relative paths]); roots are tried in order for that browser.
	browsers: tuple[tuple[str, tuple[tuple[str, str], ...]], ...] = (
		('BrowserOS neo', ((local, r'Programs\BrowserOS neo\BrowserOS neo.exe'), (program_files, r'BrowserOS neo\BrowserOS neo.exe'))),
		('BrowserOS', ((local, r'Programs\BrowserOS\BrowserOS.exe'), (program_files, r'BrowserOS\BrowserOS.exe'))),
		('Google Chrome', ((program_files, r'Google\Chrome\Application\chrome.exe'), (program_files_x86, r'Google\Chrome\Application\chrome.exe'), (local, r'Google\Chrome\Application\chrome.exe'))),
		('Brave', ((program_files, r'BraveSoftware\Brave-Browser\Application\brave.exe'), (program_files_x86, r'BraveSoftware\Brave-Browser\Application\brave.exe'), (local, r'BraveSoftware\Brave-Browser\Application\brave.exe'))),
		('Microsoft Edge', ((program_files_x86, r'Microsoft\Edge\Application\msedge.exe'), (program_files, r'Microsoft\Edge\Application\msedge.exe'), (local, r'Microsoft\Edge\Application\msedge.exe'))),
	)
	out: list[str] = []
	for _, pairs in browsers:
		for root, relative in pairs:
			if root:
				out.append(os.path.join(root, relative))
	return out


def _linux_candidates() -> list[str]:
	browsers: tuple[tuple[str, tuple[str, ...]], ...] = (
		('BrowserOS', ('/opt/browseros/browseros', '/usr/bin/browseros', '/usr/local/bin/browseros')),
		('Google Chrome', ('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome')),
		('Brave', ('/usr/bin/brave-browser', '/usr/bin/brave')),
		('Microsoft Edge', ('/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/opt/microsoft/msedge/msedge')),
	)
	out: list[str] = []
	for _, paths in browsers:
		out.extend(paths)
	return out


def own_browser_candidates(system: str, home: Path, env: Mapping[str, str]) -> list[str]:
	"""Installed-browser paths for this system, in priority order. Pure: no filesystem access."""
	if system == 'Darwin':
		return _mac_candidates(home)
	if system == 'Windows':
		return _windows_candidates(env)
	return _linux_candidates()


def find_own_browser(
	executable_path: str | None = None,
	*,
	system: str | None = None,
	home: Path | None = None,
	env: Mapping[str, str] | None = None,
	exists: Callable[[str], bool] | None = None,
) -> str:
	"""The browser `own` should drive. `BROWSER_EXECUTABLE_PATH` wins; otherwise the first installed candidate."""
	if executable_path:
		return executable_path
	check = exists or (lambda path: Path(path).exists())
	for path in own_browser_candidates(system or platform.system(), home or Path.home(), env if env is not None else os.environ):
		if check(path):
			return path
	raise ProviderError(
		'No supported browser found for BROWSER_PROVIDER=own. Install BrowserOS neo, BrowserOS, Google Chrome, Brave or '
		'Microsoft Edge, or set BROWSER_EXECUTABLE_PATH to its executable.'
	)


def own_profile_dir(configured: str | None = None) -> Path:
	"""Sepia's own browser profile folder (never the person's). Kept between jobs."""
	return Path(configured).expanduser() if configured else Path(DEFAULT_OWN_PROFILE_DIR).expanduser()


class OwnBrowserProfile(BrowserProfile):
	"""A profile Sepia owns. Unlike Browser Use's default, it is never copied to a fresh temp directory: the `own`
	profile is Sepia's own folder and must persist between jobs, and it is never the person's real Chrome profile."""

	def _copy_profile(self) -> None:
		return None


class OwnBrowserProvider:
	"""A browser already installed on this computer, started visibly in Sepia's own profile.

	The window is always visible so the person can pass a human check themselves (`wait_for_person`); the profile is
	Sepia's own folder, never the person's normal profile, so Sepia never sees their logins, tabs or history. Only one
	job may use the profile at a time (`_OWN_LOCK`). `headless` is an injection point for tests, which must not open a
	window; production always starts visible."""

	def __init__(self, settings: Settings, *, headless: bool | None = None):
		self._settings = settings
		self._headless = False if headless is None else headless
		self._session: BrowserSession | None = None
		self._locked = False

	async def open(self, workdir: Path, allowed: list[str], timeout_seconds: int) -> BrowserSession:
		await _OWN_LOCK.acquire()
		self._locked = True
		try:
			executable = find_own_browser(self._settings.executable_path)
			kwargs = _profile_kwargs(workdir, allowed)
			kwargs['user_data_dir'] = str(own_profile_dir(self._settings.own_profile_dir))
			profile = OwnBrowserProfile(headless=self._headless, executable_path=executable, **kwargs)
			self._session = BrowserSession(browser_profile=profile)
			return self._session
		except Exception:
			self._release_lock()
			raise

	async def close(self) -> None:
		session, self._session = self._session, None
		try:
			if session is not None:
				await session.kill()
		finally:
			self._release_lock()

	def _release_lock(self) -> None:
		if self._locked:
			self._locked = False
			_OWN_LOCK.release()


class AgentCoreBrowserProvider:
	"""Amazon Bedrock AgentCore Browser: a remote session behind a SigV4-signed CDP websocket.

	`start_browser_session` returns the automation stream's `streamEndpoint`; SigV4 signs that websocket URL (service
	`bedrock-agentcore`) and Browser Use connects to it as a remote browser. The session id is remembered as soon as it
	exists, so `close` can stop the remote session even when signing failed or the job errored or timed out."""

	def __init__(self, settings: Settings, *, client: Any | None = None, credentials: Any | None = None, job_credentials: CloudCredentials | None = None):
		self._settings = settings
		self._client = client
		self._job_credentials = job_credentials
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

			job = self._job_credentials
			keys = {} if job is None else {
				'aws_access_key_id': job.accessKeyId.get_secret_value(),
				'aws_secret_access_key': job.secretAccessKey.get_secret_value(),
				'aws_session_token': job.sessionToken.get_secret_value(),
			}
			session = boto3.Session(region_name=self._settings.agentcore_region, **keys)
			client = client or session.client('bedrock-agentcore')
			credentials = credentials or session.get_credentials()
			if credentials is None:
				raise ProviderError('no AWS credentials for the AgentCore browser')
		return client, credentials


class CdpBrowserProvider:
	"""A hosted browser reachable at a Chrome DevTools websocket address (`BROWSER_CDP_URL`).

	A new cloud browser company only needs settings: the websocket address and, when it authenticates with headers, a
	JSON object of them (`BROWSER_CDP_HEADERS`). Both hold an API key, so neither is ever logged or put into an error:
	`Settings` validates the address at startup and `config.redact` scrubs it from the errors agent.py reports."""

	def __init__(self, settings: Settings):
		self._settings = settings
		self._session: BrowserSession | None = None

	async def open(self, workdir: Path, allowed: list[str], timeout_seconds: int) -> BrowserSession:
		profile = BrowserProfile(
			cdp_url=self._settings.cdp_url,
			headers=dict(self._settings.cdp_headers or {}),
			is_local=False,
			**_profile_kwargs(workdir, allowed),
		)
		self._session = BrowserSession(browser_profile=profile)
		return self._session

	async def close(self) -> None:
		session, self._session = self._session, None
		if session is not None:
			await session.kill()


def _sign_websocket_url(url: str, credentials: Any, region: str) -> tuple[str, dict[str, str]]:
	"""SigV4-sign the automation-stream websocket URL (service `bedrock-agentcore`) and return it with its headers."""
	from botocore.auth import SigV4QueryAuth
	from botocore.awsrequest import AWSRequest

	request = AWSRequest(method='GET', url=url)
	SigV4QueryAuth(credentials, 'bedrock-agentcore', region, expires=_SIGNATURE_SECONDS).add_auth(request)
	return request.url, dict(request.headers)
