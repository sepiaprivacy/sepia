"""Where the browser runs: the provider factory, the AgentCore start/sign/stop, and the agent's always-close."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app import agent, providers
from app.config import Settings
from app.models import FillRequest, SearchRequest
from app.providers import AgentCoreBrowserProvider, LocalBrowserProvider, make_provider

ENDPOINT = 'wss://bedrock-agentcore.us-east-1.amazonaws.com/browser-streams/sess/automation'


def base_settings(**over) -> Settings:
	base = dict(openrouter_api_key=None, model='test/model', headless=True, concurrency=2, queue_max=20, max_steps=10,
		executable_path=None, coordinate_clicks=True, captcha_attempts=3)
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
	monkeypatch.setattr(agent, 'make_provider', lambda settings: provider)
	monkeypatch.setattr(agent, 'Agent', fake_agent(run))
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
	assert result.outcome == 'failed' and 'Timed out' in result.notes


@pytest.mark.parametrize('job', ['fill', 'search'])
async def test_provider_is_stopped_after_an_error(job, monkeypatch):
	async def run():
		return None

	client, result = await _run_job(job, monkeypatch, run=run, signing_error=True)
	assert len(client.stopped) == 1
	assert result.outcome == 'failed'


async def test_agentcore_stops_a_session_opened_with_its_own_client(tmp_path, monkeypatch):
	"""Production passes no client: the one open() makes must still be there for close()."""
	client = FakeAgentCoreClient()
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	provider = AgentCoreBrowserProvider(base_settings(provider='agentcore'))
	monkeypatch.setattr(provider, '_connect', lambda: (client, fake_credentials()))
	await provider.open(tmp_path, ['*.broker.example'], 120)
	await provider.close()
	assert len(client.stopped) == 1
