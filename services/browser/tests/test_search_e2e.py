"""People-search end to end against the local fixture site, real Chromium and the real Browser Use loop; the model
is scripted. Needs Chromium (`uv run playwright install chromium`); skipped when it is missing."""

from __future__ import annotations

import base64
from dataclasses import replace
from typing import Any

import pytest
from browser_use.llm.views import ChatInvokeCompletion

from app.agent import run_search
from app.config import Settings
from app.models import SearchRequest
from tests.fixture_site import start_fixture_site
from tests.test_e2e_fixture import _chromium_available

pytestmark = [pytest.mark.integration, pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')]

INPUTS = {'fullName': 'Jane Q Public', 'firstName': 'Jane', 'lastName': 'Public', 'city': 'Oakland', 'state': 'CA'}


class ScriptedSearchLLM:
	"""Plays a fixed list of action batches, one per model call, then reports `final`."""

	_verified_api_keys = True

	def __init__(self, steps: list[list[dict]], final: dict[str, Any]):
		self.model = 'scripted-search-llm'
		self.steps = steps
		self.final = final
		self.calls = 0
		self.refusals: list[str] = []

	@property
	def provider(self) -> str:
		return 'scripted'

	@property
	def name(self) -> str:
		return self.model

	@property
	def model_name(self) -> str:
		return self.model

	async def ainvoke(self, messages: list[Any], output_format: Any = None, **kwargs: Any) -> ChatInvokeCompletion:
		self.calls += 1
		history = '\n'.join(str(getattr(m, 'content', '')) for m in messages)
		for marker in ('Refused to open', 'Refused to type', 'went back'):
			if marker in history and marker not in self.refusals:
				self.refusals.append(marker)
		actions = self.steps[self.calls - 1] if self.calls <= len(self.steps) else [{'done': {'success': True, 'data': self.final}}]
		payload = {'thinking': '', 'evaluation_previous_goal': '', 'memory': '', 'next_goal': '', 'action': actions}
		return ChatInvokeCompletion(completion=output_format.model_validate(payload), usage=None)


FOUND = {
	'outcome': 'found',
	'notes': 'Two people named Jane Public.',
	'candidates': [
		{'listing_url': '/person/jane-q-public-oakland-ca', 'name': 'Jane Q Public', 'age': 38, 'locations': ['Oakland, CA', 'Portland, OR'], 'relatives': ['Riley Public'], 'phones': []},
		{'listing_url': '/person/jane-public-austin-tx', 'name': 'Jane Public', 'age': 71, 'locations': ['Austin, TX'], 'relatives': [], 'phones': []},
		{'listing_url': 'https://ads.example.net/jane', 'name': 'Jane Public', 'age': None, 'locations': [], 'relatives': [], 'phones': []},
	],
}


async def _leave_it_to_the_agent(session, req):
	"""Stands in for read_results, so these tests exercise the agent on a page code could have read."""
	return []


@pytest.fixture
def site():
	s = start_fixture_site()
	yield s
	s.close()


def settings() -> Settings:
	return Settings(openrouter_api_key=None, model='unused', headless=True, concurrency=1, queue_max=1, max_steps=8,
		executable_path=None, coordinate_clicks=False, captcha_attempts=1)


def request(site, path: str = '/people/results?name=Jane%20Q%20Public&state=CA') -> SearchRequest:
	return SearchRequest(url=f'{site.base_url}{path}', domains=['127.0.0.1'], inputs=INPUTS, maxCandidates=5, timeoutSeconds=120)


async def test_without_ai_code_reads_the_page_and_never_calls_a_model(site, monkeypatch):
	llm = ScriptedSearchLLM([], FOUND)
	res = await run_search(request(site).model_copy(update={'useAi': False}), settings(), llm=llm)
	assert res.outcome == 'found' and res.candidates[0].name == 'Jane Q Public', res.notes
	monkeypatch.setattr('app.agent.read_results', _leave_it_to_the_agent)
	res = await run_search(request(site).model_copy(update={'useAi': False}), settings(), llm=None)  # no key needed either
	assert (res.outcome, res.candidates, res.steps) == ('failed', [], 0) and 'Plain code' in res.notes
	assert llm.calls == 0


@pytest.mark.parametrize('missing', [{'openrouter_api_key': None}, {'model': '', 'model_base_url': 'http://127.0.0.1:9/v1'}])
async def test_without_a_model_code_still_reads_the_page(site, monkeypatch, missing):
	"""A search that may use a model, on a service that has none: code reads first, and only the model step is skipped."""
	s = replace(settings(), **missing)
	res = await run_search(request(site), s)
	assert (res.outcome, res.reason, res.steps) == ('found', '', 0) and res.candidates[0].name == 'Jane Q Public', res.notes
	monkeypatch.setattr('app.agent.read_results', _leave_it_to_the_agent)
	res = await run_search(request(site), s)
	assert (res.outcome, res.reason, res.candidates) == ('failed', 'no_model_key', [])
	assert 'Plain code found nothing' in res.notes and 'is not set' in res.notes


async def test_search_returns_candidates_with_screenshots(site):
	res = await run_search(request(site), settings(), llm=ScriptedSearchLLM([], FOUND))
	assert res.outcome == 'found', res.notes
	assert [c.name for c in res.candidates] == ['Jane Q Public', 'Jane Public']  # the off-site ad is dropped
	assert res.candidates[0].listingUrl == f'{site.base_url}/person/jane-q-public-oakland-ca'
	assert res.candidates[0].locations == ['Oakland, CA', 'Portland, OR']
	for c in res.candidates:
		assert c.screenshot and base64.b64decode(c.screenshot).startswith(b'\x89PNG')
	assert res.screenshot is not None
	assert '/person/jane-q-public-oakland-ca' in site.visits  # code opened the listing for its screenshot
	assert site.submissions == []  # nothing was ever submitted


async def test_search_refuses_opt_out_pages_and_other_typing(site, monkeypatch):
	monkeypatch.setattr('app.agent.read_results', _leave_it_to_the_agent)
	steps = [
		[{'navigate': {'url': f'{site.base_url}/optout', 'new_tab': False}}],
		[{'navigate': {'url': f'{site.base_url}/checkout?report=1', 'new_tab': False}}],
	]
	llm = ScriptedSearchLLM(steps, FOUND)
	res = await run_search(request(site), settings(), llm=llm)
	assert res.outcome == 'found'
	assert 'Refused 2' in res.notes
	assert '/optout' not in site.visits and not any(v.startswith('/checkout') for v in site.visits)
	assert site.submissions == []


async def test_search_with_no_results(site, monkeypatch):
	monkeypatch.setattr('app.agent.read_results', _leave_it_to_the_agent)
	res = await run_search(request(site), settings(), llm=ScriptedSearchLLM([], {'outcome': 'none', 'candidates': [], 'notes': 'No results.'}))
	assert res.outcome == 'none' and res.candidates == []
	assert res.screenshot is not None


async def test_search_fills_the_form_in_code_before_the_agent(site):
	# Start on the fixture's search form, not its results page: code should submit it before the scripted agent runs.
	req = SearchRequest(url=f'{site.base_url}/people', domains=['127.0.0.1'], inputs=INPUTS, maxCandidates=5, timeoutSeconds=120)
	res = await run_search(req, settings(), llm=ScriptedSearchLLM([], FOUND))
	assert res.outcome == 'found'
	assert any(v.startswith('/people/results') for v in site.visits)


async def test_reads_listing_pages_without_a_model(site):
	urls = [f'{site.base_url}/person/jane-q-public-oakland-ca', f'{site.base_url}/optout', 'https://ads.example.net/jane']
	res = await run_search(request(site).model_copy(update={'readUrls': urls, 'useAi': False}), settings())
	assert [p.url for p in res.pages] == urls[:1], res.notes  # an opt-out page and another site are never opened
	assert 'Jane' in res.pages[0].text and res.pages[0].screenshot and res.steps == 0
	assert res.pages[0].finalUrl == urls[0]
	assert site.submissions == []


async def test_a_listing_page_that_redirects_reports_where_it_ended(site):
	"""A site that sends a removed listing to its search page: the caller must see that this is not the listing's page."""
	url = f'{site.base_url}/person/removed-and-redirected'
	res = await run_search(request(site).model_copy(update={'readUrls': [url], 'useAi': False}), settings())
	assert [p.url for p in res.pages] == [url], res.notes
	assert res.pages[0].finalUrl == f'{site.base_url}/people'
	assert 'Find anyone' in res.pages[0].text


async def test_only_the_first_listings_get_a_screenshot(site):
	res = await run_search(request(site).model_copy(update={'useAi': False, 'maxCandidates': 40, 'maxScreenshots': 1}), settings())
	assert [bool(c.screenshot) for c in res.candidates][:2] == [True, False]
