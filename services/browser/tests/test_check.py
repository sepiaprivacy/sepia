"""POST /check: what a page is, in real Chromium against made-up pages on this computer, and that looking sends nothing."""

from __future__ import annotations

import base64
import http.server
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field

import httpx
import pytest

from app.check import Look, judge, run_check
from app.main import create_app
from app.models import CheckRequest
from tests.test_api import settings
from tests.test_e2e_fixture import _chromium_available

_FORM = """<form action="/results" method="get"><label>First name <input name="first"></label>
<label>Last name <input name="last"></label><label>City <input name="city"></label><button>Search</button></form>"""
# Tells the server when anything is typed, clicked or submitted.
_TELLTALE = """<script>for (const e of ['input', 'change', 'keydown', 'click', 'pointerdown', 'submit'])
addEventListener(e, () => fetch('/touched/' + e, {method: 'POST'}), true);</script>"""
_WIDGET = '<div class="g-recaptcha" style="width:304px;height:78px">I am not a robot</div>'

PAGES: dict[str, tuple[int, str, str]] = {
	'/form': (200, 'Acme People', f'<h1>Find anyone</h1>{_FORM}'),
	'/form-late': (200, 'Acme People', f"<div id=x></div><template id=t>{_FORM}</template><script>setTimeout(() => x.append(t.content.cloneNode(true)), 1500)</script>"),
	'/form-widget': (200, 'Acme People', _FORM + _WIDGET),
	'/no-form': (200, 'Acme People', '<h1>Find anyone</h1><p>Our new app is here.</p>'),
	'/newsletter': (200, 'Acme People', '<form action="/news"><input name="name" placeholder="Name"><input type="email" name="email"></form>'),
	'/check': (403, 'Just a moment...', '<h1>people.example</h1><p>Verify you are human by completing the action below.</p>'),
	'/check-widget': (200, 'people.example', _WIDGET),
	'/check-passes': (200, 'Just a moment...', f"<p id=p>One moment</p><template id=t>{_FORM}</template><script>setTimeout(() => {{ document.title = 'Acme'; p.replaceWith(t.content.cloneNode(true)) }}, 1500)</script>"),
	'/refused': (403, 'Attention Required! | Cloudflare', '<h1>Sorry, you have been blocked</h1><p>You are unable to access people.example.</p>'),
	'/refused-empty': (403, '', ''),
	'/gone': (404, 'Not found', '<h1>Not found</h1>'),
	'/broken': (503, 'Error', '<h1>Service unavailable</h1>'),
}


@dataclass
class Site:
	base: str = ''
	requests: list[tuple[str, str, str]] = field(default_factory=list)


@pytest.fixture
def site() -> Iterator[Site]:
	s = Site()

	class Handler(http.server.BaseHTTPRequestHandler):
		def _answer(self) -> None:
			body = self.rfile.read(int(self.headers.get('content-length') or 0)).decode()
			s.requests.append((self.command, self.path, body))
			if self.path == '/moved':
				self.send_response(302)
				self.send_header('location', s.base.replace('127.0.0.1', 'localhost') + '/form')
				self.end_headers()
				return
			status, title, html = PAGES.get(self.path, (404, '', ''))
			data = f'<!doctype html><html><head><title>{title}</title>{_TELLTALE}</head><body>{html}</body></html>'.encode()
			self.send_response(status)
			self.send_header('content-type', 'text/html')
			self.send_header('content-length', str(len(data)))
			self.end_headers()
			self.wfile.write(data)

		do_GET = do_POST = _answer  # noqa: N815

		def log_message(self, *args: object) -> None:
			pass

	server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
	s.base = f'http://127.0.0.1:{server.server_address[1]}'
	threading.Thread(target=server.serve_forever, daemon=True).start()
	yield s
	server.shutdown()
	server.server_close()


@pytest.mark.integration
@pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')
@pytest.mark.parametrize(('path', 'verdict', 'reason'), [
	('/form', 'works', None),
	('/form-late', 'works', None),
	('/form-widget', 'works', None),
	('/check-passes', 'works', None),
	('/no-form', 'unreadable', 'no_form'),
	('/newsletter', 'unreadable', 'no_form'),
	('/check', 'human_check', 'check_page'),
	('/check-widget', 'human_check', 'check_page'),
	('/refused', 'turned_away', 'refused'),
	('/refused-empty', 'turned_away', 'refused'),
	('/gone', 'unreadable', 'page_gone'),
	('/broken', 'unreadable', 'server_error'),
])
async def test_every_kind_of_page_and_nothing_is_sent(site: Site, path: str, verdict: str, reason: str | None):
	r = await run_check(CheckRequest(url=site.base + path, domains=['127.0.0.1']), settings())
	assert (r.result, r.reason) == (verdict, reason), r
	assert base64.b64decode(r.screenshot or '').startswith(b'\x89PNG')
	# One visit to the page, as it is: no query, no body, no other page, no key, no click, no form sent.
	assert [q for q in site.requests if q[1] != '/favicon.ico'] == [('GET', path, '')]


@pytest.mark.integration
@pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')
async def test_a_site_that_does_not_answer():
	r = await run_check(CheckRequest(url='http://127.0.0.1:9/', domains=['127.0.0.1']), settings())
	assert (r.result, r.reason, r.screenshot) == ('unreadable', 'not_reached', None)


@pytest.mark.integration
@pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')
async def test_a_site_that_sends_us_to_another_one_is_not_read_there(site: Site):
	r = await run_check(CheckRequest(url=site.base + '/moved', domains=['127.0.0.1']), settings())
	assert r.result == 'unreadable' and r.reason in ('moved', 'not_reached') and r.screenshot is None, r
	assert {(method, body) for method, _, body in site.requests} == {('GET', '')}


async def test_a_browser_that_does_not_start_is_our_error():
	r = await run_check(CheckRequest(url='https://www.acme-people.example/', domains=['acme-people.example']), settings(executable_path='/nowhere/chromium'))
	assert (r.result, r.reason) == ('our_error', 'browser_error')


def test_judge():
	on = ['people.example']
	url = 'https://people.example/'
	assert judge(Look(url=url, text='too many requests ' + 'x' * 2000), True, on) == ('works', None)
	assert judge(Look(url=url, text='We never sell. Access denied is a film. ' + 'x' * 2000), False, on) == ('unreadable', 'no_form')
	assert judge(Look(url='https://elsewhere.example/'), True, on) == ('unreadable', 'moved')
	assert judge(Look(url='chrome-error://chromewebdata/'), False, on) == ('unreadable', 'not_reached')
	assert judge(Look(url='https://people.example/optout'), True, on) == ('unreadable', 'no_form')
	assert judge(Look(url=url, title='people.example', status=403, widget=True), False, on) == ('human_check', 'check_page')
	assert judge(Look(url=url, status=429, text='x' * 2000), False, on) == ('turned_away', 'refused')


async def test_the_request_has_no_place_for_a_person():
	app = create_app(settings())
	good = {'url': 'https://www.acme-people.example/', 'domains': ['acme-people.example']}
	async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://localhost') as c:
		for extra in (
			{'inputs': {'fullName': 'Jane Q Public'}}, {'values': {'email': 'jane@example.com'}}, {'model': 'x'},
			{'url': 'https://www.acme-people.example/?name=Jane'}, {'url': 'https://www.acme-people.example/#Jane'},
			{'url': 'https://www.acme-people.example/{first}-{last}'}, {'url': 'unknown'}, {'url': 'file:///etc/hosts'}, {'domains': []},
		):
			assert (await c.post('/check', json={**good, **extra})).status_code == 400, extra
	off = await run_check(CheckRequest(url='https://elsewhere.example/', domains=['acme-people.example']), settings())
	assert (off.result, off.reason) == ('our_error', 'bad_address')
	private = await run_check(CheckRequest(url='http://127.0.0.1/', domains=['127.0.0.1']), settings(block_private=True))
	assert (private.result, private.reason) == ('our_error', 'bad_address')
