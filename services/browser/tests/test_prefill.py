"""The code-first search form fill: it types only the supplied inputs, refuses opt-out/account/payment actions and
challenge pages, and leaves the agent to do the work when the fields are not clear. Unit tests use a fake CDP session;
the integration tests drive the local fixture site with real Chromium."""

from __future__ import annotations

import asyncio
import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from app import agent, prefill
from app.config import Settings
from app.models import SearchInputs, SearchRequest
from app.prefill import prefill_search_form, search_values
from app.providers import LocalBrowserProvider

INPUTS = SearchInputs(fullName='Jane Q Public', firstName='Jane', lastName='Public', city='Oakland', state='CA')
PLAIN = SearchInputs(fullName='Jane Q Public', city='Oakland', state='CA')


def search_request(url: str = 'https://people.example/find') -> SearchRequest:
	return SearchRequest(url=url, domains=['people.example'], inputs=INPUTS, timeoutSeconds=60)


class FakeCdpSession:
	"""A BrowserSession stand-in: programmable evaluate results, records every expression."""

	def __init__(self, url: str, values: list[object]):
		self.url = url
		self.values = list(values)
		self.expressions: list[str] = []
		self.cdp_client = SimpleNamespace(send=SimpleNamespace(Runtime=SimpleNamespace(evaluate=self._evaluate)))
		self.session_id = 'fake'

	async def _evaluate(self, params: dict, session_id: str | None = None) -> dict:
		self.expressions.append(params['expression'])
		value = self.values.pop(0) if self.values else None
		return {'result': {'value': value}}

	async def get_current_page_url(self) -> str:
		return self.url

	async def get_or_create_cdp_session(self) -> FakeCdpSession:
		return self


def test_search_values_split_a_full_name_and_drop_missing_parts():
	values = search_values(PLAIN)
	assert values == {'firstName': 'Jane', 'lastName': 'Public', 'fullName': 'Jane Q Public', 'city': 'Oakland', 'state': 'CA'}
	assert search_values(SearchInputs(fullName='Cher', state='CA')) == {'firstName': 'Cher', 'fullName': 'Cher', 'state': 'CA'}


async def test_fills_the_found_fields_and_submits(monkeypatch):
	found = {'found': True, 'form': 0, 'roles': {'firstName': 0, 'lastName': 1, 'state': 2}, 'action': 'https://people.example/results'}
	session = FakeCdpSession('https://people.example/find', [found, True])
	assert await prefill_search_form(session, search_request()) is True
	assert len(session.expressions) == 2
	fill = session.expressions[1]
	assert 'Jane' in fill and 'Public' in fill and 'CA' in fill
	assert 'jane.abc@example.com' not in fill and 'password' not in fill


async def test_does_nothing_when_no_name_field_is_found(monkeypatch):
	session = FakeCdpSession('https://people.example/find', [{'found': False}])
	assert await prefill_search_form(session, search_request()) is False
	assert len(session.expressions) == 1  # only the find call


async def test_does_nothing_on_a_challenge_page(monkeypatch):
	async def challenge(session):
		return True

	monkeypatch.setattr(prefill, 'challenge_present', challenge)
	session = FakeCdpSession('https://people.example/find', [])
	assert await prefill_search_form(session, search_request()) is False
	assert session.expressions == []


async def test_refuses_a_form_that_posts_to_an_opt_out_page():
	found = {'found': True, 'form': 0, 'roles': {'fullName': 0}, 'action': 'https://people.example/optout'}
	session = FakeCdpSession('https://people.example/find', [found])
	assert await prefill_search_form(session, search_request()) is False
	assert len(session.expressions) == 1  # never reached the submit call


async def test_refuses_when_the_current_page_is_not_the_site():
	session = FakeCdpSession('https://evil.example/find', [])
	assert await prefill_search_form(session, search_request()) is False
	assert session.expressions == []


async def test_a_broken_evaluate_never_raises():
	class Broken(FakeCdpSession):
		async def _evaluate(self, params, session_id=None):
			raise RuntimeError('cdp went away')

	session = Broken('https://people.example/find', [])
	assert await prefill_search_form(session, search_request()) is False


# ───────────── the agent's wrapper ─────────────

class FakeNavSession:
	def __init__(self, fail: bool = False):
		self.fail = fail
		self.navigated: list[str] = []

	async def navigate_to(self, url: str) -> None:
		if self.fail:
			raise RuntimeError('no page')
		self.navigated.append(url)


async def test_prepare_search_page_keeps_the_agent_on_the_page_we_opened(monkeypatch):
	async def fake_prefill(session, req):
		return True

	monkeypatch.setattr(agent, 'prefill_search_form', fake_prefill)
	session = FakeNavSession()
	req = search_request()
	assert await agent._prepare_search_page(session, req) is True
	assert session.navigated == [req.url]


async def test_prepare_search_page_lets_the_agent_navigate_when_ours_fails(monkeypatch):
	async def fake_prefill(session, req):
		raise AssertionError('must not be called')

	monkeypatch.setattr(agent, 'prefill_search_form', fake_prefill)
	session = FakeNavSession(fail=True)
	assert await agent._prepare_search_page(session, search_request()) is False


# ───────────── integration: the local fixture site ─────────────

def _chromium_available() -> bool:
	caches = [Path.home() / 'Library/Caches/ms-playwright', Path.home() / '.cache/ms-playwright', Path('/ms-playwright')]
	return any(c.exists() and any(c.glob('chromium*')) for c in caches) or bool(shutil.which('chromium'))


integration = pytest.mark.integration
requires_chromium = pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')


def _settings() -> Settings:
	return Settings(openrouter_api_key=None, model='unused', headless=True, concurrency=1, queue_max=1, max_steps=5,
		executable_path=None, coordinate_clicks=False, captcha_attempts=1)


@pytest.fixture
def site():
	from tests.fixture_site import start_fixture_site

	s = start_fixture_site()
	yield s
	s.close()


@integration
@requires_chromium
async def test_prefill_submits_the_fixture_search_form(site, tmp_path):
	provider = LocalBrowserProvider(_settings())
	session = await provider.open(tmp_path, ['127.0.0.1'], 120)
	await asyncio.wait_for(session.start(), timeout=60)
	try:
		await session.navigate_to(f'{site.base_url}/people')
		req = SearchRequest(url=f'{site.base_url}/people', domains=['127.0.0.1'], inputs=INPUTS, timeoutSeconds=60)
		assert await prefill_search_form(session, req) is True
		await asyncio.sleep(0.5)
		assert any(v.startswith('/people/results') for v in site.visits)
		assert 'name=Jane' in next(v for v in site.visits if v.startswith('/people/results'))
	finally:
		await provider.close()


@integration
@requires_chromium
async def test_prefill_leaves_the_opt_out_page_alone(site, tmp_path):
	provider = LocalBrowserProvider(_settings())
	session = await provider.open(tmp_path, ['127.0.0.1'], 120)
	await asyncio.wait_for(session.start(), timeout=60)
	try:
		await session.navigate_to(f'{site.base_url}/optout')
		req = SearchRequest(url=f'{site.base_url}/optout', domains=['127.0.0.1'], inputs=INPUTS, timeoutSeconds=60)
		assert await prefill_search_form(session, req) is False
		await asyncio.sleep(0.2)
		assert site.submissions == []
	finally:
		await provider.close()
