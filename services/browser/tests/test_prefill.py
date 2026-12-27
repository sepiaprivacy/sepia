"""The code-first search form fill: against the local fixture site and through the agent's wrapper. The detailed
field-matching cases live in `test_browser_choice.py`; this keeps the existing fixture site and a fake session in the
loop too."""

from __future__ import annotations

import asyncio
import shutil
from pathlib import Path

import pytest

from app import agent, prefill
from app.config import Settings
from app.models import SearchInputs, SearchRequest
from app.providers import LocalBrowserProvider

INPUTS = SearchInputs(fullName='Jane Q Public', firstName='Jane', lastName='Public', city='Oakland', state='CA')


def search_request(url: str = 'https://people.example/') -> SearchRequest:
	return SearchRequest(url=url, domains=['people.example'], inputs=INPUTS, timeoutSeconds=60)


def test_already_searched_recognises_a_results_address():
	assert prefill.already_searched(search_request('https://people.example/find/jane-public/ca'))
	assert prefill.already_searched(search_request('https://people.example/s?n=Jane%20Public'))
	assert not prefill.already_searched(search_request('https://people.example/'))


def test_search_values_never_hold_a_middle_name():
	values = prefill.search_values(INPUTS)
	assert values['firstName'] == 'Jane' and values['lastName'] == 'Public' and values['fullName'] == 'Jane Public'
	assert values['city'] == 'Oakland' and values['state'] == 'CA'
	# A surname of more than one word stays whole, in its own box and in the box for the full name.
	for last in ('de la Cruz', 'Smith-Jones', 'Garcia Lopez'):
		values = prefill.search_values(SearchInputs(fullName=f'Maria Elena {last}', firstName='Maria', lastName=last))
		assert (values['firstName'], values['lastName'], values['fullName']) == ('Maria', last, f'Maria {last}')
	# Without the two parts the name is typed as given: which words are the surname is not guessed here.
	assert prefill.search_values(SearchInputs(fullName='Jane Q Public'))['fullName'] == 'Jane Q Public'


def test_a_surname_with_spaces_is_recognised_in_a_results_address():
	inputs = SearchInputs(fullName='Maria de la Cruz', firstName='Maria', lastName='de la Cruz')
	assert prefill.already_searched(search_request('https://people.example/find/maria-de-la-cruz').model_copy(update={'inputs': inputs}))


class FakeNavSession:
	def __init__(self, fail: bool = False):
		self.fail = fail
		self.navigated: list[str] = []

	async def navigate_to(self, url: str) -> None:
		if self.fail:
			raise RuntimeError('no page')
		self.navigated.append(url)


async def test_prepare_search_page_keeps_the_agent_on_the_page_we_opened(monkeypatch):
	async def fake_prefill(session, req, typed=None):
		return True

	monkeypatch.setattr(agent, 'prefill_search_form', fake_prefill)
	session = FakeNavSession()
	req = search_request()
	assert await agent._prepare_search_page(session, req) is True
	assert session.navigated == [req.url]


async def test_prepare_search_page_lets_the_agent_navigate_when_ours_fails(monkeypatch):
	async def fake_prefill(session, req, typed=None):
		raise AssertionError('must not be called')

	monkeypatch.setattr(agent, 'prefill_search_form', fake_prefill)
	assert await agent._prepare_search_page(FakeNavSession(fail=True), search_request()) is False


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
		assert await prefill.prefill_search_form(session, req) is True
		assert any(v.startswith('/people/results') for v in site.visits)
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
		assert await prefill.prefill_search_form(session, req) is False
		assert site.submissions == []
	finally:
		await provider.close()
