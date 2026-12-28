"""Which browser a search uses (BROWSER_SEARCH_FALLBACKS), any hosted browser by address (`cdp`), the search form filled
in code, and the queue's hard cap while a person passes a human check."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import replace

import pytest

from app import agent, prefill, providers
from app.config import Settings, redact
from app.jobs import JobQueue
from app.models import SearchRequest, SearchResult
from app.waits import current_person_wait
from tests.test_e2e_fixture import _chromium_available
from tests.test_search_e2e import INPUTS, settings

SECRET = 'wss://connect.browsers.example?apiKey=sk-secret-123'


def request(url: str = 'https://people.example/', timeout: int = 200) -> SearchRequest:
	return SearchRequest(url=url, domains=['people.example', '127.0.0.1'], inputs=INPUTS, timeoutSeconds=timeout)


def script(monkeypatch, outcomes: dict[str, str], reasons: dict[str, str] | None = None) -> list[str]:
	used: list[str] = []

	async def once(req, s, llm=None):
		used.append(s.provider)
		return SearchResult(outcome=outcomes[s.provider], candidates=[], finalUrl=None, screenshot=None, notes='', steps=1, model='m', seconds=1, reason=(reasons or {}).get(s.provider, ''))

	monkeypatch.setattr(agent, '_search_once', once)
	return used


@pytest.mark.parametrize('answer', ['blocked', 'captcha_failed', 'failed', 'found', 'none'])
async def test_once_the_site_has_answered_no_other_browser_is_tried(monkeypatch, answer):
	used = script(monkeypatch, {'local': answer, 'agentcore': 'found'})
	assert (await agent.run_search(request(), replace(settings(), search_fallbacks=('agentcore',)))).outcome == answer
	assert used == ['local']


async def test_a_browser_that_does_not_start_is_replaced_by_the_next(monkeypatch):
	used = script(monkeypatch, {'local': 'failed', 'agentcore': 'found', 'own': 'found'}, {'local': 'browser_error'})
	res = await agent.run_search(request(), replace(settings(), search_fallbacks=('agentcore', 'own')))
	assert used == ['local', 'agentcore'] and res.outcome == 'found' and 'local, agentcore' in res.notes


async def test_no_new_browser_without_time_for_it(monkeypatch):
	used = script(monkeypatch, {'local': 'failed', 'agentcore': 'found'}, {'local': 'browser_error'})
	await agent.run_search(request(timeout=45), replace(settings(), search_fallbacks=('agentcore',)))
	assert used == ['local']


@pytest.mark.parametrize('url', [None, '', 'http://x.example', 'ws://x.example', 'wss://'])
def test_cdp_needs_a_secure_address_and_never_repeats_it(url):
	with pytest.raises(ValueError) as e:
		replace(settings(), provider='cdp', cdp_url=url)
	assert 'x.example' not in str(e.value)
	with pytest.raises(ValueError):
		replace(settings(), search_fallbacks=('cdp',), cdp_url=url)


def test_settings_from_the_environment(monkeypatch):
	monkeypatch.setenv('BROWSER_SEARCH_FALLBACKS', ' agentcore, cdp ')
	monkeypatch.setenv('BROWSER_CDP_URL', SECRET)
	monkeypatch.setenv('BROWSER_CDP_HEADERS', '{"x-api-key": "header-secret"}')
	s = Settings.from_env()
	assert s.search_fallbacks == ('agentcore', 'cdp') and s.cdp_headers == {'x-api-key': 'header-secret'}
	assert redact(f'cannot reach {SECRET} with header-secret', s) == 'cannot reach [redacted] with [redacted]'
	monkeypatch.setenv('BROWSER_CDP_HEADERS', 'header-secret')
	with pytest.raises(ValueError) as e:
		Settings.from_env()
	assert 'header-secret' not in str(e.value)
	monkeypatch.setenv('BROWSER_SEARCH_FALLBACKS', 'nonsense')
	monkeypatch.delenv('BROWSER_CDP_HEADERS')
	with pytest.raises(ValueError):
		Settings.from_env()


async def test_a_cdp_failure_keeps_the_key_out_of_logs_and_notes(monkeypatch, caplog):
	class Broken:
		def __init__(self, **kwargs): ...

		async def start(self):
			raise ConnectionError(f'could not connect to {SECRET}')

		async def kill(self): ...

	monkeypatch.setattr(providers, 'BrowserSession', Broken)
	caplog.set_level(logging.DEBUG)
	res = await agent.run_search(request(), replace(settings(), provider='cdp', cdp_url=SECRET), llm=object())
	assert res.outcome == 'failed' and '[redacted]' in res.notes
	assert 'sk-secret-123' not in res.notes and 'sk-secret-123' not in caplog.text


async def test_waiting_for_a_person_does_not_use_up_the_hard_cap(monkeypatch):
	monkeypatch.setattr('app.jobs.HARD_CAP_GRACE', 0.3)

	async def job(req):
		wait = current_person_wait()
		wait.start()
		await asyncio.sleep(0.8)
		wait.finish()
		return SearchResult(outcome='found', candidates=[], finalUrl=None, screenshot=None, notes='', steps=1, model='m', seconds=1)

	async def stuck(req):
		await asyncio.sleep(30)

	class Now:
		timeoutSeconds, url, model = 0, 'https://people.example/', None

	assert (await JobQueue(job, 1, 1, job, 5).submit_search(Now())).outcome == 'found'
	assert (await asyncio.wait_for(JobQueue(stuck, 1, 1, stuck, 5).submit_search(Now()), 5)).outcome == 'failed'


# ── the search form, in a real page ──

NAME = '<input name="firstName" placeholder="First name"><input name="lname" placeholder="Last name">'
STATE = '<select name="st" aria-label="State"><option value="">All</option><option value="5">California</option><option value="37">Ohio</option></select>'
GO = '<button>Search</button>'


def form(inner: str, action: str = '/results') -> str:
	return f'<form action="{action}">{inner}</form>'


@pytest.fixture
async def page():
	if not _chromium_available():
		pytest.skip('no Chromium installed')
	from playwright.async_api import async_playwright

	async with async_playwright() as p:
		browser = await p.chromium.launch()
		pg = await browser.new_page()
		await pg.route('**/*', lambda r: r.fulfill(content_type='text/html', body=pg.html if r.request.url == 'https://people.example/' else 'other page'))
		yield pg
		await browser.close()


class Session:
	"""The few calls prefill makes, on a Playwright page."""

	def __init__(self, pg):
		self.pg = pg

	async def get_current_page_url(self):
		return self.pg.url

	async def navigate_to(self, url):
		await self.pg.goto(url)


async def fill(monkeypatch, pg, html: str) -> tuple[bool, str]:
	async def evaluate(session, expression):
		return await session.pg.evaluate(expression)

	async def cleared(session):
		return True

	monkeypatch.setattr(prefill, 'evaluate', evaluate)
	monkeypatch.setattr(prefill, 'challenge_cleared', cleared)
	pg.html = html
	await pg.goto('https://people.example/')
	return await prefill.prefill_search_form(Session(pg), request()), pg.url


async def test_fills_names_city_and_a_state_list(monkeypatch, page):
	done, url = await fill(monkeypatch, page, form(NAME + '<input name="city" placeholder="City">' + STATE + GO))
	assert done and url == 'https://people.example/results?firstName=Jane&lname=Public&city=Oakland&st=5'


async def test_fills_one_name_and_one_place(monkeypatch, page):
	done, url = await fill(monkeypatch, page, form('<input name="q" placeholder="Full name"><input name="loc" placeholder="City, State or Zip">' + GO))
	assert done and url == 'https://people.example/results?q=Jane+Public&loc=Oakland%2C+CA'


@pytest.mark.parametrize('html', [
	form(NAME + '<input name="email" placeholder="Email">' + GO),  # newsletter or contact
	form(NAME + '<textarea name="message"></textarea>' + GO),
	form(NAME + '<input type="password" name="p">' + GO),
	form(NAME + '<label><input type="checkbox" name="agree"> I agree to the terms</label>' + GO),
	form(NAME + GO, action='/optout'),
	form(NAME + GO, action='https://elsewhere.example/search'),
	form('<input name="firstName" placeholder="First name">' + GO),
	form('<input name="phone" placeholder="Phone number">' + GO),
	f'<div style="display:none">{form(NAME + GO)}</div>',
	'<p>No form here</p>',
])
async def test_leaves_anything_else_alone(monkeypatch, page, html):
	assert await fill(monkeypatch, page, html) == (False, 'https://people.example/')


async def test_waits_for_a_form_that_appears_after_the_page(monkeypatch, page):
	# menstoppingviolence.org and nationalpublicdata.com, 2026-12-23: looked at once, the page was still loading and had
	# no form yet, so the search was given up.
	late = f'<div id="here"></div><script>setTimeout(() => {{ here.innerHTML = {form(NAME + GO)!r} }}, 1200)</script>'
	done, url = await fill(monkeypatch, page, late)
	assert done and url == 'https://people.example/results?firstName=Jane&lname=Public'


async def test_waits_for_the_page_to_load_before_it_searches(monkeypatch, page):
	# The form's fields have no names; the site's own script builds the address, and it only runs once the page has
	# loaded. Submitted before that, the search went to "/?" and found nothing.
	async def slow_picture(route):
		await asyncio.sleep(1.5)
		await route.fulfill(content_type='image/png', body=b'')

	await page.route('**/slow.png', slow_picture)
	html = (
		'<form><input placeholder="First name" id="f"><input placeholder="Last name" id="l">' + GO + '</form><img src="/slow.png">'
		"<script>addEventListener('load', () => document.forms[0].addEventListener('submit', (e) => { e.preventDefault(); location.href = '/people/' + f.value + '-' + l.value }))</script>"
	)
	goto = page.goto
	monkeypatch.setattr(page, 'goto', lambda url: goto(url, wait_until='commit'))
	done, url = await fill(monkeypatch, page, html)
	assert done and url == 'https://people.example/people/Jane-Public'


def test_a_results_address_is_not_searched_again():
	assert prefill.already_searched(request('https://people.example/find/jane-public/ca'))
	assert prefill.already_searched(request('https://people.example/s?n=Jane%20Public'))
	assert not prefill.already_searched(request('https://people.example/'))


async def test_a_page_that_clears_by_itself_is_waited_for(monkeypatch):
	from app import guard

	shown = iter([True, True, False])

	async def present(session):
		return next(shown, False)

	monkeypatch.setattr(guard, 'challenge_present', present)
	assert await guard.challenge_cleared(object(), 5)

	async def stays(session):
		return True

	monkeypatch.setattr(guard, 'challenge_present', stays)
	assert not await guard.challenge_cleared(object(), 1)
