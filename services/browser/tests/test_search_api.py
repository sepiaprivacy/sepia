"""POST /search with the agent replaced by a fake runner: contract shape, validation, the shared queue."""

from __future__ import annotations

import asyncio

import httpx

from app.main import create_app
from app.models import FillRequest, FillResult, SearchCandidate, SearchProof, SearchRequest, SearchResult
from tests.test_api import GOOD as FILL, PNG_1PX, ok_runner, settings

SEARCH = {
	'url': 'https://www.acme-people.example/people/results?name=Jane%20Q%20Public',
	'domains': ['acme-people.example'],
	'inputs': {'fullName': 'Jane Q Public', 'firstName': 'Jane', 'lastName': 'Public', 'city': 'Oakland', 'state': 'CA'},
}
KEYS = {'outcome', 'candidates', 'finalUrl', 'screenshot', 'notes', 'steps', 'model', 'seconds', 'pages', 'reason', 'costUsd', 'promptTokens', 'completionTokens'}
CANDIDATE_KEYS = {'listingUrl', 'name', 'age', 'locations', 'relatives', 'phones', 'screenshot'}


async def ok_search(req: SearchRequest) -> SearchResult:
	c = SearchCandidate(listingUrl='https://www.acme-people.example/person/jane-1', name='Jane Q Public', age=38, locations=['Oakland, CA'], relatives=[], phones=[], screenshot=PNG_1PX)
	return SearchResult(outcome='found', candidates=[c], finalUrl=req.url, screenshot=PNG_1PX, notes='One match.', steps=4, model=req.model or 'test/model', seconds=9.0)


def client(runner=ok_runner, search=ok_search, **over) -> httpx.AsyncClient:
	app = create_app(settings(**over), runner=runner, search_runner=search)
	return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://localhost')


async def test_search_returns_contract_shape():
	async with client() as c:
		r = await c.post('/search', json=SEARCH)
	assert r.status_code == 200, r.text
	body = r.json()
	assert set(body) == KEYS and body['outcome'] == 'found'
	assert set(body['candidates'][0]) == CANDIDATE_KEYS


async def test_the_proof_is_sent_when_there_is_one_and_left_out_when_not():
	async def with_proof(req: SearchRequest) -> SearchResult:
		proof = SearchProof(startUrl=req.url, searchedName='Jane Public', nameSent=True, startedAt=1, finishedAt=2, browser='local')
		return (await ok_search(req)).model_copy(update={'proof': proof})

	async with client(search=with_proof) as c:
		body = (await c.post('/search', json=SEARCH)).json()
	assert set(body) == KEYS | {'proof'}
	assert set(body['proof']) == {'startUrl', 'finalUrl', 'pageTitle', 'searchedName', 'nameSent', 'searchedPlace', 'startedAt', 'finishedAt', 'answer', 'httpStatus', 'browser'}


async def test_search_rejects_bad_requests():
	async with client() as c:
		for patch in ({'domains': []}, {'inputs': {'fullName': 'Jane', 'password': 'x'}}, {'url': 'nope'}):
			r = await c.post('/search', json={**SEARCH, **patch})
			assert r.status_code == 400, (patch, r.text)


async def test_search_never_logs_the_name(caplog):
	caplog.set_level('INFO')
	async with client() as c:
		await c.post('/search', json=SEARCH)
	text = caplog.text
	assert 'acme-people.example' in text
	assert 'Jane' not in text and 'Public' not in text


async def test_fill_and_search_share_one_queue():
	gate = asyncio.Event()
	running = 0
	peak = 0

	async def slow_fill(req: FillRequest) -> FillResult:
		nonlocal running, peak
		running += 1
		peak = max(peak, running)
		await gate.wait()
		running -= 1
		return await ok_runner(req)

	async def slow_search(req: SearchRequest) -> SearchResult:
		nonlocal running, peak
		running += 1
		peak = max(peak, running)
		await gate.wait()
		running -= 1
		return await ok_search(req)

	async with client(slow_fill, slow_search, concurrency=1, queue_max=1) as c:
		a = asyncio.create_task(c.post('/fill', json=FILL))
		b = asyncio.create_task(c.post('/search', json=SEARCH))
		await asyncio.sleep(0.2)
		assert running == 1
		over = await c.post('/search', json=SEARCH)
		assert over.status_code == 503
		gate.set()
		ra, rb = await asyncio.gather(a, b)
	assert ra.status_code == 200 and rb.status_code == 200 and peak == 1


async def test_search_url_off_site_or_forbidden_is_refused_before_a_browser_starts():
	from app.agent import run_search

	off = await run_search(SearchRequest(**{**SEARCH, 'url': 'https://elsewhere.example/x'}), settings(openrouter_api_key='k'))
	assert off.outcome == 'failed' and 'domains' in off.notes
	opt = await run_search(SearchRequest(**{**SEARCH, 'url': 'https://www.acme-people.example/optout'}), settings(openrouter_api_key='k'))
	assert opt.outcome == 'failed' and 'opt-out' in opt.notes
