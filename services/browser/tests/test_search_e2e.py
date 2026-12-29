"""People-search end to end against the local fixture site, real Chromium and the real Browser Use loop; the model
is scripted. Needs Chromium (`uv run playwright install chromium`); skipped when it is missing."""

from __future__ import annotations

import base64
import re
import time
from dataclasses import replace
from typing import Any

import pytest
from browser_use.llm.views import ChatInvokeCompletion

from app.agent import run_search
from app.config import Settings
from app.models import SearchRequest
from tests import fixture_site
from tests.fixture_site import start_fixture_site
from tests.scripted_llm import _text_of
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
		executable_path=None, coordinate_clicks=False)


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
	nobody = {'outcome': 'none', 'candidates': [], 'notes': 'No results.'}
	# The page lists two people: a model that says "none" is not believed.
	res = await run_search(request(site), settings(), llm=ScriptedSearchLLM([], nobody))
	assert res.outcome == 'failed' and res.candidates == [] and res.screenshot is not None
	# The page itself says so: no model is asked at all.
	llm = ScriptedSearchLLM([], nobody)
	res = await run_search(request(site, '/people/none?name=Jane%20Public'), settings(), llm=llm)
	assert (res.outcome, res.candidates, llm.calls) == ('none', [], 0), res.notes


async def search_page(site, path: str):
	return await run_search(request(site, path).model_copy(update={'useAi': False, 'timeoutSeconds': 60}), settings())


@pytest.mark.parametrize('path,outcome,answer', [
	('/people/none?name=Jane%20Public', 'none', "We didn't find Jane Public."),
	('/people/none-widget?name=Jane%20Public', 'none', 'No Result for "Jane Public"'),
	('/people/check?name=Jane%20Public', 'captcha_failed', 'Verify you are human by completing the action below.'),
	('/people/refused?name=Jane%20Public', 'blocked', 'Access denied'),
	('/people/empty?name=Jane%20Public', 'failed', None),
])
async def test_every_outcome_comes_with_its_proof(site, path, outcome, answer):
	before = time.time() * 1000
	res = await search_page(site, path)
	assert res.outcome == outcome, res.notes
	p = res.proof
	assert (p.startUrl, p.finalUrl, p.answer, p.browser) == (site.base_url + path, site.base_url + path, answer, 'local')
	assert (p.searchedName, p.searchedPlace, p.pageTitle) == ('Jane Public', None, 'Acme People')
	assert before - 1 <= p.startedAt <= p.finishedAt <= time.time() * 1000 + 1
	assert res.screenshot
	assert (p.nameSent, res.why) == (True, 'no_answer' if outcome == 'failed' else None)


@pytest.mark.parametrize('path,why', [
	('/people/none-states', 'no_answer'), ('/people/none-age', 'no_answer'), ('/people/none-buttons', 'no_answer'), ('/people/other-words', 'captcha_box'),
])
async def test_a_page_that_may_list_somebody_or_speaks_unknown_words_is_unread(site, path, why):
	res = await search_page(site, f'{path}?name=Jane%20Public')
	assert (res.outcome, res.proof.answer, res.why) == ('failed', None, why), res.notes


async def test_a_check_before_the_search_says_the_name_was_never_sent(site):
	res = await search_page(site, '/people/check')
	assert (res.outcome, res.proof.nameSent, res.proof.searchedPlace) == ('captcha_failed', False, None), res.notes


async def test_a_model_that_saw_somebody_and_says_none_is_not_believed(site, monkeypatch):
	seen = {'listing_url': 'https://elsewhere.example/1', 'name': 'Jane Public', 'age': 38, 'locations': ['Austin, TX'], 'relatives': [], 'phones': []}
	says_none = {'outcome': 'none', 'candidates': [seen], 'notes': 'Nobody.'}
	# Somebody the page never showed is nobody, and the page still does not say that there are none.
	res = await run_search(request(site, '/people/empty?name=Jane%20Public'), settings(), llm=ScriptedSearchLLM([], says_none))
	assert (res.outcome, res.proof.answer, res.why) == ('failed', None, 'no_answer'), res.notes
	monkeypatch.setitem(fixture_site.PAGES, '/people/empty', '<!doctype html><title>Acme People</title><p><a href="https://elsewhere.example/1">Jane Public, Years: 38</a></p>')
	res = await run_search(request(site, '/people/empty?name=Jane%20Public'), settings(), llm=ScriptedSearchLLM([], says_none))
	assert (res.outcome, res.proof.answer, res.why) == ('blocked', None, 'no_link'), res.notes


async def test_people_are_read_beside_an_embedded_captcha_widget(site):
	res = await search_page(site, '/people/results-widget?name=Jane%20Public')
	assert res.outcome == 'found' and [c.name for c in res.candidates] == ['Jane Q Public', 'Jane Public'], res.notes


async def test_one_name_box_is_filled_without_the_middle_name(site):
	# mylife.com, 2026-12: one box for the whole name. The site took everything after the first word for the surname.
	res = await run_search(request(site, '/people').model_copy(update={'useAi': False}), settings())
	assert res.outcome == 'found' and any(v == '/people/results?name=Jane+Public&state=CA' for v in site.visits)
	assert (res.proof.searchedName, res.proof.nameSent, res.proof.searchedPlace) == ('Jane Public', True, 'CA')  # the form has no box for a city
	assert res.proof.answer == '2 results for Jane Q Public'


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


async def test_a_human_check_or_a_refusal_ends_the_search_without_a_model(site):
	for path, outcome in (('/people/check', 'captcha_failed'), ('/people/refused', 'blocked')):
		llm = ScriptedSearchLLM([], FOUND)
		res = await run_search(request(site, f'{path}?name=Jane%20Public'), settings(), llm=llm)
		assert (res.outcome, llm.calls, res.steps, bool(res.screenshot)) == (outcome, 0, 0, True), res.notes
		assert res.proof.answer


class PressesSearch(ScriptedSearchLLM):
	"""Types the name, then goes for the check, then presses the search button beside it."""

	def __init__(self, order: list[str]):
		super().__init__([], {'outcome': 'found', 'candidates': [], 'notes': ''})
		self.order = order

	async def ainvoke(self, messages, output_format=None, **kwargs):
		state = '\n'.join(_text_of(m) for m in messages)
		at = {'name': r'\[(\d+)\]<input[^>]*name=name\b', 'box': r'\[(\d+)\]<button[^>]*I am not a robot', 'letters': r'\[(\d+)\]<input[^>]*captcha_answer', 'go': r'\[(\d+)\]<button[^>]*type=submit'}
		self.steps = []
		for what in self.order:
			m = re.findall(at[what], state)
			assert m, (what, state[-3000:])
			index = int(m[-1])
			self.steps.append([{'input': {'index': index, 'text': 'Jane Public' if what == 'name' else 'XK7P2'}}] if what in ('name', 'letters') else [{'click': {'index': index}}])
		return await super().ainvoke(messages, output_format, **kwargs)


@pytest.mark.parametrize('order', [['name', 'go'], ['box'], ['letters', 'box']])
async def test_a_check_inside_the_search_form_is_never_touched_and_the_search_is_not_sent(site, order):
	res = await run_search(request(site, '/people-check'), settings(), llm=PressesSearch(order))
	assert (res.outcome, res.why, res.candidates) == ('captcha_failed', 'captcha_box', []), res.notes
	assert site.touched == [] and not any(v.startswith('/people/results') for v in site.visits)
	assert res.screenshot and res.proof.finalUrl == f'{site.base_url}/people-check'


async def test_reading_listings_stops_at_a_human_check_or_a_refusal(site):
	first, last = f'{site.base_url}/person/jane-q-public-oakland-ca', f'{site.base_url}/person/jane-public-austin-tx'
	for bad, note in (('/person/check', 'human check'), ('/person/refused', 'refused')):
		site.visits.clear()
		res = await run_search(request(site).model_copy(update={'readUrls': [first, site.base_url + bad, last], 'useAi': False}), settings())
		assert [p.url for p in res.pages] == [first] and note in res.notes and '/person/jane-public-austin-tx' not in site.visits
	res = await run_search(request(site).model_copy(update={'readUrls': [f'{site.base_url}/person/check'], 'useAi': False}), settings())
	assert (res.outcome, res.pages) == ('captcha_failed', [])


async def test_says_when_the_listing_pages_do_not_let_us_in(site, monkeypatch):
	first, last = '/person/jane-q-public-oakland-ca', '/person/jane-public-austin-tx'
	monkeypatch.setitem(fixture_site.PAGES, first, fixture_site.PEOPLE_REFUSED)
	monkeypatch.setitem(fixture_site.STATUS, first, 403)
	res = await run_search(request(site).model_copy(update={'useAi': False}), settings())
	assert (res.outcome, res.listingsClosed, [bool(c.screenshot) for c in res.candidates]) == ('found', 'blocked', [False, False])
	assert last not in site.visits


async def test_a_model_reads_a_page_code_cannot_and_only_what_it_prints_counts(site, monkeypatch):
	monkeypatch.setitem(fixture_site.PAGES, '/people/table', '<!doctype html><title>Acme People</title><table>'
		'<tr><td><a href="/person/jane-q-public-oakland-ca">Jane Public</a></td><td>Years: 38</td><td>Oakland CA</td></tr>'
		'<tr><td><a href="/person/jane-public-austin-tx">Jane Public</a></td><td>Years: 71</td><td>Austin TX</td></tr></table>')
	made_up = {'listing_url': '/person/made-up', 'name': 'Jane Public', 'age': 38, 'locations': ['Oakland, CA'], 'relatives': [], 'phones': []}
	mixed = {**made_up, 'listing_url': '/person/jane-public-austin-tx', 'relatives': ['Riley Public']}
	llm = ScriptedSearchLLM([], {'outcome': 'found', 'notes': '', 'candidates': [made_up, mixed, {**made_up, 'listing_url': '/person/jane-q-public-oakland-ca'}]})
	seen: list[str] = []
	real = llm.ainvoke
	async def ainvoke(messages, *args, **kwargs):
		seen.extend(_text_of(m) for m in messages)
		return await real(messages, *args, **kwargs)
	monkeypatch.setattr(llm, 'ainvoke', ainvoke)
	res = await run_search(request(site, '/people/table?name=Jane%20Public'), settings(), llm=llm)
	assert any('href=/person/jane-q-public-oakland-ca' in t for t in seen)  # the model is shown where a link leads
	assert [(c.listingUrl.rsplit('/', 1)[1], c.age, c.locations, c.relatives) for c in res.candidates] == [('jane-public-austin-tx', None, [], []), ('jane-q-public-oakland-ca', 38, ['Oakland, CA'], [])]


async def test_only_the_first_listings_get_a_screenshot(site):
	res = await run_search(request(site).model_copy(update={'useAi': False, 'maxCandidates': 40, 'maxScreenshots': 1}), settings())
	assert [bool(c.screenshot) for c in res.candidates][:2] == [True, False]


class PressesLLM(ScriptedSearchLLM):
	"""Presses the elements whose line in the page's state matches, one after another, then reports `final`."""

	def __init__(self, lines: list[str], final: dict[str, Any]):
		super().__init__([], final)
		self.lines, self.told = list(lines), ''

	async def ainvoke(self, messages: list[Any], output_format: Any = None, **kwargs: Any) -> ChatInvokeCompletion:
		text = '\n'.join(_text_of(m) for m in messages)
		self.told += text if 'accepts a legal statement' in text else ''
		self.steps = [[]] * self.calls
		if self.lines:
			found = re.findall(r'\[(\d+)\]<' + self.lines.pop(0), text)
			assert found, text[-3000:]
			self.steps.append([{'click': {'index': int(found[-1])}}])
		return await super().ainvoke(messages, output_format, **kwargs)


async def test_a_search_never_accepts_terms_for_the_person(site):
	llm = PressesLLM([r'button', r'input[^>]*type=checkbox', r'label'], {'outcome': 'blocked', 'notes': 'The site wants an agreement first.', 'candidates': []})
	res = await run_search(request(site, '/people/agree'), settings(), llm=llm)
	assert (res.outcome, res.candidates) == ('blocked', []) and 'wants an agreement' in res.notes and 'Refused 3' in res.notes
	assert 'accepts a legal statement' in llm.told
	assert not any(v.startswith('/people/results') for v in site.visits)
