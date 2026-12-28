"""POST /page: one listing's own page, its text line by line, its picture and the proof. Made-up pages on this computer."""

from __future__ import annotations

import base64
import time

import httpx
import pytest

from app import pages
from app.answer import PageView
from app.main import create_app
from app.models import PageRequest
from app.pages import judge_page, page_lines, read_page, text_hash
from tests.test_api import settings
from tests.test_e2e_fixture import _chromium_available, site  # noqa: F401

real = [pytest.mark.integration, pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')]


def with_browser(f):
	for mark in real:
		f = mark(f)
	return f


async def read(site, path: str):  # noqa: F811
	return await read_page(PageRequest(url=site.base_url + path, domains=['127.0.0.1']), settings())


@with_browser
async def test_a_listing_comes_back_line_by_line_with_its_proof(site):  # noqa: F811
	before = time.time() * 1000
	res = await read(site, '/person/full')
	assert (res.outcome, res.why, res.reason, res.truncated) == ('read', None, '', False)
	lines = {line.text: line.kind for line in res.lines}
	assert [t for t, k in lines.items() if k == 'main'] == ['Jane Q Public', 'Age 38', 'Lives in Oakland, CA', 'Used to live in Portland, OR']
	# Other people beside the listing are marked, and words nobody can see are not there at all.
	assert lines['Janet Public, 71, Austin, TX'] == 'side' and lines['View full report'] == 'button'
	assert not any('Ignore your rules' in t for t in lines)
	assert res.textHash == text_hash(res.lines) and base64.b64decode(res.screenshot).startswith(b'\x89PNG')
	p = res.proof
	assert (p.startUrl, p.finalUrl, p.pageTitle, p.httpStatus, p.browser, p.answer) == (f'{site.base_url}/person/full', f'{site.base_url}/person/full', 'Jane Q Public in Oakland, CA', 200, 'local', None)
	assert before - 1 <= p.startedAt <= p.finishedAt <= time.time() * 1000 + 1
	assert [v for v in site.visits if v != '/favicon.ico'] == ['/person/full'] and site.submissions == []


@with_browser
@pytest.mark.parametrize(('path', 'outcome', 'why', 'status', 'said'), [
	('/person/gone', 'read', None, 404, None),  # the site's own words that it is gone are what the caller needs
	('/person/broken', 'failed', 'server_error', 500, None),
	('/person/blank', 'failed', 'empty', 200, None),
	('/person/refused', 'blocked', None, 403, 'Access denied'),
	('/person/check', 'captcha_failed', None, 403, 'Verify you are human by completing the action below.'),
])
async def test_what_else_a_page_can_be(site, path, outcome, why, status, said):  # noqa: F811
	res = await read(site, path)
	assert (res.outcome, res.why, res.proof.httpStatus, res.proof.answer) == (outcome, why, status, said)
	assert res.screenshot and bool(res.lines) == (outcome == 'read')
	if path == '/person/gone':
		assert res.lines[0].text == 'This profile is no longer available'


@with_browser
async def test_a_page_the_site_moved_is_read_where_it_ended_or_not_at_all(site):  # noqa: F811
	res = await read(site, '/person/removed-and-redirected')
	assert res.outcome == 'read' and res.proof.finalUrl == f'{site.base_url}/people'
	away = await read(site, '/person/moved-away')
	assert away.outcome == 'failed' and away.why in ('left_site', 'not_opened') and away.screenshot is None and away.lines == []


async def test_an_address_that_may_not_be_opened_never_reaches_a_browser(monkeypatch):
	monkeypatch.setattr(pages, 'make_provider', lambda *a: pytest.fail('a browser was started'))
	for url in ('https://elsewhere.example/p/1', 'https://people.example@elsewhere.example/p/1', 'https://people.example/optout', 'https://people.example/login?next=/p/1'):
		res = await read_page(PageRequest(url=url, domains=['people.example']), settings())
		assert (res.outcome, res.why) == ('failed', 'bad_address'), url
	private = await read_page(PageRequest(url='http://127.0.0.1/p/1', domains=['127.0.0.1']), settings(block_private=True))
	assert private.why == 'bad_address'


async def test_a_browser_that_does_not_start_is_our_failure():
	res = await read_page(PageRequest(url='https://people.example/p/1', domains=['people.example']), settings(executable_path='/nowhere/chromium'))
	assert (res.outcome, res.why, res.reason) == ('failed', 'broke', 'browser_error')


async def test_the_route_takes_an_address_and_nothing_to_type_and_logs_the_host_only(monkeypatch, caplog):
	caplog.set_level('INFO')
	good = {'url': 'https://people.example/optout?name=Jane-Public', 'domains': ['people.example']}
	async with httpx.AsyncClient(transport=httpx.ASGITransport(app=create_app(settings())), base_url='http://localhost') as c:
		body = (await c.post('/page', json=good)).json()
		assert set(body) == {'outcome', 'why', 'lines', 'textHash', 'truncated', 'screenshot', 'seconds', 'reason', 'proof'}
		assert set(body['proof']) == {'startUrl', 'finalUrl', 'pageTitle', 'startedAt', 'finishedAt', 'answer', 'httpStatus', 'browser'}
		for bad in ({'values': {'fullName': 'Jane'}}, {'model': 'x'}, {'url': 'file:///etc/hosts'}, {'domains': []}):
			assert (await c.post('/page', json={**good, **bad})).status_code == 400, bad
	assert 'people.example' in caplog.text and 'Jane' not in caplog.text


def test_lines_are_safe_to_store_and_cut_with_a_word_about_it():
	view = PageView(url='https://people.example/p/1', blocks=(('  Jane\x00 Public \n Age 38', True), ('Half \ud83d character', False)))
	lines, truncated = page_lines(view)
	assert [(x.text, x.kind) for x in lines] == [('Jane Public', 'main'), ('Age 38', 'main'), ('Half character', 'side')] and not truncated
	lines, truncated = page_lines(PageView(blocks=(('word ' * 9000, True), ('after', True))))
	assert truncated and len(lines) == 1 and len(lines[0].text) == 20_000


def test_judge_page():
	on = ['people.example']
	at = lambda url, *said, **over: judge_page(PageView(url=url, status=200, blocks=tuple((s, True) for s in said), **over), on)[:2]  # noqa: E731
	assert at('https://people.example/p/1', 'Jane Public') == ('read', None)
	assert at('https://people.example/login', 'Sign in') == ('failed', 'left_site')
	assert at('chrome-error://chromewebdata/') == ('failed', 'not_opened')
	assert at('https://people.example/p/1', 'Hm.', title='Just a moment...') == ('captcha_failed', 'page_title')
	assert at('https://people.example/p/1', ' ') == ('failed', 'empty')
