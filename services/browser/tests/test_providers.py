"""Where the browser runs: the provider factory, the AgentCore start/sign/stop, and the agent's always-close."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app import agent, providers
from app.config import Settings, redact
from app.models import FillRequest, SearchRequest
from app.providers import AgentCoreBrowserProvider, CdpBrowserProvider, LocalBrowserProvider, make_provider

ENDPOINT = 'wss://bedrock-agentcore.us-east-1.amazonaws.com/browser-streams/sess/automation'


def base_settings(**over) -> Settings:
	base = dict(openrouter_api_key=None, model='test/model', headless=True, concurrency=2, queue_max=20, max_steps=10,
		executable_path=None, coordinate_clicks=True)
	base.update(over)
	return Settings(**base)


class FakeAgentCoreClient:
	"""The two boto3 calls the provider makes, in memory."""

	def __init__(self):
		self.started: list[dict] = []
		self.stopped: list[dict] = []

	def start_browser_session(self, **kwargs):
		self.started.append(kwargs)
		return {'sessionId': 'sess123', 'streams': {'automationStream': {'streamEndpoint': ENDPOINT, 'streamStatus': 'ACTIVE'}}}

	def stop_browser_session(self, **kwargs):
		self.stopped.append(kwargs)


def fake_credentials():
	from botocore.credentials import Credentials

	return Credentials('AKIDEXAMPLE', 'secret')


class FakeBrowserSession:
	"""Stands in for browser_use.BrowserSession so no CDP connection is attempted."""

	def __init__(self, browser_profile=None, **kwargs):
		self.browser_profile = browser_profile

	async def start(self):
		return self

	async def kill(self):
		return None


def test_local_is_the_default(monkeypatch):
	monkeypatch.delenv('BROWSER_PROVIDER', raising=False)
	settings = Settings.from_env()
	assert settings.provider == 'local'
	assert isinstance(make_provider(settings), LocalBrowserProvider)


def test_unknown_provider_is_rejected_at_startup(monkeypatch):
	monkeypatch.setenv('BROWSER_PROVIDER', 'bogus')
	with pytest.raises(ValueError):
		Settings.from_env()
	with pytest.raises(ValueError):
		base_settings(provider='nope')


def test_agentcore_settings_defaults(monkeypatch):
	monkeypatch.setenv('BROWSER_PROVIDER', 'agentcore')
	monkeypatch.delenv('AGENTCORE_BROWSER_ID', raising=False)
	monkeypatch.delenv('AGENTCORE_REGION', raising=False)
	settings = Settings.from_env()
	assert settings.provider == 'agentcore'
	assert settings.agentcore_browser_id == 'aws.browser.v1'
	assert settings.agentcore_region == 'us-east-1'
	assert isinstance(make_provider(settings), AgentCoreBrowserProvider)


async def test_local_provider_builds_the_same_profile(tmp_path):
	provider = LocalBrowserProvider(base_settings())
	session = await provider.open(tmp_path, ['*.broker.example'], 300)
	profile = session.browser_profile
	assert profile.headless is True
	assert profile.accept_downloads is False
	assert profile.allowed_domains == ['*.broker.example']
	assert profile.cdp_url is None


async def test_agentcore_starts_a_signed_session_and_stops_it(tmp_path, monkeypatch):
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	client = FakeAgentCoreClient()
	provider = AgentCoreBrowserProvider(base_settings(provider='agentcore'), client=client, credentials=fake_credentials())

	session = await provider.open(tmp_path, ['*.broker.example'], 300)

	assert len(client.started) == 1
	started = client.started[0]
	assert started['browserIdentifier'] == 'aws.browser.v1'
	assert started['sessionTimeoutSeconds'] == 360
	assert started['viewPort'] == {'width': 1280, 'height': 900}
	assert started['name'].startswith('sepia-')
	profile = session.browser_profile
	assert profile.is_local is False
	assert profile.cdp_url.startswith('wss://bedrock-agentcore.us-east-1.amazonaws.com/')
	assert 'X-Amz-Signature=' in profile.cdp_url
	assert 'X-Amz-Credential=' in profile.cdp_url

	await provider.close()
	assert client.stopped == [{'browserIdentifier': 'aws.browser.v1', 'sessionId': 'sess123'}]
	await provider.close()  # idempotent: the remote session is stopped exactly once
	assert len(client.stopped) == 1


async def test_agentcore_stops_the_session_when_signing_fails(tmp_path, monkeypatch):
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	client = FakeAgentCoreClient()

	def boom(*args, **kwargs):
		raise RuntimeError('signing failed')

	monkeypatch.setattr(providers, '_sign_websocket_url', boom)
	provider = AgentCoreBrowserProvider(base_settings(provider='agentcore'), client=client, credentials=fake_credentials())
	with pytest.raises(RuntimeError):
		await provider.open(tmp_path, ['*.broker.example'], 300)
	assert client.stopped == [{'browserIdentifier': 'aws.browser.v1', 'sessionId': 'sess123'}]


SEARCH = {
	'url': 'https://www.acme-people.example/people/results?name=Jane%20Q%20Public',
	'domains': ['acme-people.example'],
	'inputs': {'fullName': 'Jane Q Public', 'firstName': 'Jane', 'lastName': 'Public', 'state': 'CA'},
}
FILL = {
	'url': 'https://www.example-broker.com/privacy/optout',
	'values': {'fullName': 'Jane Q Public'},
	'goal': 'Submit a deletion request',
	'timeoutSeconds': 120,
}


def fake_agent(run):
	class _FakeAgent:
		def __init__(self, **kwargs):
			self.tools = SimpleNamespace(set_coordinate_clicking=lambda *a, **k: None)
			self.history = SimpleNamespace(number_of_steps=lambda: 0, get_structured_output=lambda *a: None)

		async def run(self, **kwargs):
			await run()

	return _FakeAgent


async def _run_job(job: str, monkeypatch, *, run, signing_error: bool = False):
	"""Run the real run_fill/run_search with a fake AgentCore provider and no browser or model."""
	client = FakeAgentCoreClient()
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	provider = AgentCoreBrowserProvider(base_settings(provider='agentcore'), client=client, credentials=fake_credentials())
	monkeypatch.setattr(agent, 'make_provider', lambda settings, credentials=None: provider)
	monkeypatch.setattr(agent, 'Agent', fake_agent(run))

	async def stays(session, domains, asked):
		return agent.Stay()

	monkeypatch.setattr(agent, 'stay_on_site', stays)
	if signing_error:
		monkeypatch.setattr(providers, '_sign_websocket_url', lambda *a, **k: (_ for _ in ()).throw(RuntimeError('signing failed')))
	settings = base_settings(provider='agentcore')
	if job == 'fill':
		res = await agent.run_fill(FillRequest(**FILL), settings, llm=object())
	else:
		res = await agent.run_search(SearchRequest(**SEARCH), settings, llm=object())
	return client, res


@pytest.mark.parametrize('job', ['fill', 'search'])
async def test_provider_is_stopped_after_success(job, monkeypatch):
	async def run():
		return None

	client, _ = await _run_job(job, monkeypatch, run=run)
	assert len(client.stopped) == 1


@pytest.mark.parametrize('job', ['fill', 'search'])
async def test_provider_is_stopped_after_a_timeout(job, monkeypatch):
	async def run():
		raise TimeoutError

	client, result = await _run_job(job, monkeypatch, run=run)
	assert len(client.stopped) == 1
	# A form job that ran out of time before the model took a step is our outage, not the site's failure.
	assert result.outcome == ('unavailable' if job == 'fill' else 'failed') and 'Timed out' in result.notes


@pytest.mark.parametrize('job', ['fill', 'search'])
async def test_provider_is_stopped_after_an_error(job, monkeypatch):
	async def run():
		return None

	client, result = await _run_job(job, monkeypatch, run=run, signing_error=True)
	assert len(client.stopped) == 1
	# The browser never started: for a form that is recorded as ours (`unavailable`), never as the broker's failure.
	assert result.outcome == ('unavailable' if job == 'fill' else 'failed')
	# A search has no such outcome, so it says the same in `reason`: the caller keeps it off the site's record.
	assert result.reason == 'browser_error'


async def test_agentcore_stops_a_session_opened_with_its_own_client(tmp_path, monkeypatch):
	"""Production passes no client: the one open() makes must still be there for close()."""
	client = FakeAgentCoreClient()
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	provider = AgentCoreBrowserProvider(base_settings(provider='agentcore'))
	monkeypatch.setattr(provider, '_connect', lambda: (client, fake_credentials()))
	await provider.open(tmp_path, ['*.broker.example'], 120)
	await provider.close()
	assert len(client.stopped) == 1


# ───────────── cdp: any hosted browser with a DevTools websocket ─────────────

class KillTrackingSession(FakeBrowserSession):
	"""FakeBrowserSession that records kill() so cdp teardown can be asserted."""

	def __init__(self, browser_profile=None, **kwargs):
		super().__init__(browser_profile=browser_profile, **kwargs)
		self.killed = 0

	async def kill(self):
		self.killed += 1


def test_cdp_requires_a_url(monkeypatch):
	monkeypatch.setenv('BROWSER_PROVIDER', 'cdp')
	monkeypatch.delenv('BROWSER_CDP_URL', raising=False)
	with pytest.raises(ValueError):
		Settings.from_env()


def test_cdp_rejects_a_non_wss_address(monkeypatch):
	monkeypatch.setenv('BROWSER_PROVIDER', 'cdp')
	monkeypatch.setenv('BROWSER_CDP_URL', 'https://browser.example/devtools?token=SECRET')
	with pytest.raises(ValueError) as exc:
		Settings.from_env()
	assert 'SECRET' not in str(exc.value)  # the address holds the key: never echo it


def test_cdp_rejects_ws_off_localhost(monkeypatch):
	monkeypatch.setenv('BROWSER_PROVIDER', 'cdp')
	monkeypatch.setenv('BROWSER_CDP_URL', 'ws://browser.example/devtools')
	with pytest.raises(ValueError):
		Settings.from_env()


def test_cdp_allows_wss_and_localhost_ws(monkeypatch):
	monkeypatch.setenv('BROWSER_PROVIDER', 'cdp')
	monkeypatch.setenv('BROWSER_CDP_URL', 'wss://browser.example/devtools/browser/abc')
	settings = Settings.from_env()
	assert settings.provider == 'cdp'
	assert isinstance(make_provider(settings), CdpBrowserProvider)
	monkeypatch.setenv('BROWSER_CDP_URL', 'ws://localhost:9222/devtools/browser/abc')
	assert Settings.from_env().cdp_url == 'ws://localhost:9222/devtools/browser/abc'


def test_cdp_headers_are_parsed(monkeypatch):
	monkeypatch.setenv('BROWSER_PROVIDER', 'cdp')
	monkeypatch.setenv('BROWSER_CDP_URL', 'wss://browser.example/devtools?token=SECRET')
	monkeypatch.setenv('BROWSER_CDP_HEADERS', '{"Authorization": "Bearer SECRET", "X-Api-Key": "key"}')
	settings = Settings.from_env()
	assert settings.cdp_headers == {'Authorization': 'Bearer SECRET', 'X-Api-Key': 'key'}


def test_cdp_bad_headers_do_not_leak(monkeypatch):
	monkeypatch.setenv('BROWSER_PROVIDER', 'cdp')
	monkeypatch.setenv('BROWSER_CDP_URL', 'wss://browser.example/devtools')
	monkeypatch.setenv('BROWSER_CDP_HEADERS', '{"Authorization": "Bearer SUPER-SECRET"')  # broken JSON
	with pytest.raises(ValueError) as exc:
		Settings.from_env()
	assert 'SUPER-SECRET' not in str(exc.value)


def test_redact_removes_the_url_and_headers():
	settings = base_settings(provider='cdp', cdp_url='wss://browser.example/devtools?token=SECRET', cdp_headers={'Authorization': 'Bearer TOP-SECRET'})
	text = redact('connect wss://browser.example/devtools?token=SECRET failed (Bearer TOP-SECRET)', settings)
	assert 'SECRET' not in text and text.count('[redacted]') == 2


async def test_cdp_provider_connects_with_the_url_and_headers(tmp_path, monkeypatch):
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	settings = base_settings(provider='cdp', cdp_url='wss://browser.example/devtools?token=SECRET', cdp_headers={'Authorization': 'Bearer SECRET'})
	provider = CdpBrowserProvider(settings)
	session = await provider.open(tmp_path, ['*.broker.example'], 300)
	profile = session.browser_profile
	assert profile.cdp_url == 'wss://browser.example/devtools?token=SECRET'
	assert profile.headers == {'Authorization': 'Bearer SECRET'}
	assert profile.is_local is False
	assert profile.accept_downloads is False
	assert profile.allowed_domains == ['*.broker.example']  # every existing rule still applies


async def test_cdp_provider_closes_its_connection_once(tmp_path, monkeypatch):
	monkeypatch.setattr(providers, 'BrowserSession', KillTrackingSession)
	settings = base_settings(provider='cdp', cdp_url='wss://browser.example/devtools')
	provider = CdpBrowserProvider(settings)
	session = await provider.open(tmp_path, ['*.broker.example'], 300)
	await provider.close()
	await provider.close()
	assert session.killed == 1


@pytest.mark.parametrize('job', ['fill', 'search'])
async def test_cdp_connection_is_closed_after_a_job_error(job, monkeypatch):
	killed: list[bool] = []

	class S(KillTrackingSession):
		async def kill(self):
			killed.append(True)

	async def boom():
		raise RuntimeError('browser failed to start')

	monkeypatch.setattr(providers, 'BrowserSession', S)
	provider = CdpBrowserProvider(base_settings(provider='cdp', cdp_url='wss://browser.example/devtools'))
	monkeypatch.setattr(agent, 'make_provider', lambda settings, credentials=None: provider)
	monkeypatch.setattr(agent, 'Agent', fake_agent(boom))
	settings = base_settings(provider='cdp', cdp_url='wss://browser.example/devtools')
	if job == 'fill':
		await agent.run_fill(FillRequest(**FILL), settings, llm=object())
	else:
		await agent.run_search(SearchRequest(**SEARCH), settings, llm=object())
	assert killed == [True]


def test_a_jobs_own_credentials_reach_aws_and_never_a_log(monkeypatch):
	import boto3

	from app.models import CloudCredentials

	seen = {}

	class FakeSession:
		def __init__(self, **kwargs):
			seen.update(kwargs)

		def client(self, name):
			return object()

		def get_credentials(self):
			return object()

	monkeypatch.setattr(boto3, 'Session', FakeSession)
	job = CloudCredentials(accessKeyId='ASIAX', secretAccessKey='secret-x', sessionToken='token-x')
	AgentCoreBrowserProvider(Settings(openrouter_api_key=None, model='m', headless=True, concurrency=1, queue_max=1, max_steps=1, executable_path=None, coordinate_clicks=False), job_credentials=job)._connect()
	assert (seen['aws_access_key_id'], seen['aws_secret_access_key'], seen['aws_session_token']) == ('ASIAX', 'secret-x', 'token-x')
	assert 'secret-x' not in repr(job) and 'token-x' not in str(job)
