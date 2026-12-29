"""Reading sites that make a visitor wait, ask questions, open tabs or want something first. Invented pages with the structure of real ones."""

from __future__ import annotations

import re
import time

import pytest

from app import answer
from app.answer import Accept, PageView, Place
from app.agent import run_search
from app.progress import says_busy
from app.search import forbidden_for_search
from app.walls import Field
from tests import fixture_site
from tests.fixture_site import _people_page, start_fixture_site
from tests.test_e2e_fixture import _chromium_available
from tests.test_search_e2e import ScriptedSearchLLM, request, settings
from tests.scripted_llm import _text_of
from tests.test_walls import NOT_PRESSES, PRESSES

pytestmark = [pytest.mark.integration, pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')]

CARD = '<div class="card"><h3>Jane Q Public, 38</h3><p>Oakland, CA</p><p>Related to: Riley Public, Sam Doe</p>{}</div>'
RESULT = CARD.format('<a href="/person/jane-q-public-oakland-ca">View Details</a>')
FCRA_BOX = ('<h2>Please confirm before we continue</h2><label><input type="checkbox" id="ok"> I will not use this information for decisions about employment, insurance or any other purpose '
	'restricted by the Fair Credit Reporting Act (FCRA).</label><button onclick="fetch(\'/touched/agreed\', {method: \'POST\'})">Continue</button>')
EMAIL_BOX = ('<p>To see your results, we need this basic information:</p><form action="/touched/email" method="post"><label>Your Email Address <input type="email" name="user[email]"></label>'
	'<button>Continue</button><p>By clicking "Continue", you agree to our Terms of Service and Privacy Policy.</p></form>')


def steps(*screens: tuple[float, str]) -> str:
	"""A page that shows one screen after another by itself, each after that many seconds."""
	show = ''.join(f'setTimeout(() => {{ document.getElementById("s").innerHTML = {html!r}; }}, {int(at * 1000)});' for at, html in screens)
	return _people_page(f'<div id="s"><p>Searching Jane P. in CA</p><p>Looking up billions of records</p></div><script>{show}</script>')


def form(action: str, more: str = '', inside: str = '') -> str:
	return (f'<form action="{action}" method="get"{more}><label>First name <input name="first"></label><label>Last name <input name="last"></label>{inside}<button>Search</button></form>')


PAGES = {
	'/slow': steps((3, '<p>42%</p>'), (6, '<p>Compiling your results</p>'), (12, RESULT)),
	# A question on the way, which nobody has to answer. The next screen comes only after it.
	'/asks': _people_page('<div id="s"><p>Searching Jane P. in CA</p></div><script>setTimeout(() => { document.getElementById("s").innerHTML = `<p>Can you share the following details?</p><input name="age">'
		f'<button onclick="fetch(\'/touched/continue\', {{method: \'POST\'}})">Continue</button><a href="#" id="skip">I\'m not sure.</a>`; document.getElementById("skip").onclick = () => {{ document.getElementById("s").innerHTML = "<p>Building your report</p>"; setTimeout(() => {{ document.getElementById("s").innerHTML = `{RESULT}`; }}, 3000); }}; }}, 1500);</script>'),
	# The page after the form is slow to come, and shows people without an exact age.
	'/home-late': _people_page(form('/late').replace('method="get"', 'method="get" onsubmit="event.preventDefault(); setTimeout(() => { location.href = \'/late?last=Public\'; }, 9000)"')),
	'/late': _people_page('<div><h3>Jane Public</h3><p>Oakland, CA</p><p>70s</p><button>See more</button></div>'),
	'/endless': steps(*((i, f'<p>{i}%</p>') for i in range(1, 90))),
	'/fcra': steps((2, FCRA_BOX)),
	'/email': _people_page(f'<h1>Searching for Jane P.</h1>{EMAIL_BOX}'),
	'/card': _people_page('<h1>Your report is ready</h1><form><label>Card number <input name="cardnumber" autocomplete="cc-number"></label><label>Email <input type="email"></label><button>Start my trial</button></form>'),
	'/join': _people_page('<h1>Create your account</h1><form><label>Email <input type="email"></label><label>Password <input type="password"></label><button>Sign up</button></form>'),
	# People are shown, and every way on leads to a payment.
	'/teaser': _people_page('<h1>We found 2 people</h1>' + CARD.format('<button>Open Report</button>') + '<div class="card"><h3>Jane Public</h3><p>Age 71</p><p>Austin, TX</p><a href="/checkout?r=2">Open Report</a></div>'),
	'/teaser-fcra': _people_page(CARD.format('') + FCRA_BOX),
	# The site has nobody. What looks like people are an advertiser's.
	'/adverts': _people_page('<h1>Bad request</h1><p>Please try again.</p><h2>Sponsored</h2><div><a href="/promo/addclick?r=1&i=0"><p>Jane Public · Age 38 · Oakland, CA</p><b>Open</b></a></div>'
		'<div><p>Jane C Public · Age 50 · Austin, TX</p><a href="https://elsewhere.example/x">Open</a></div>'),
	# Links that name the person and are other lists, and a relative of the same name.
	'/directory/jane-public': _people_page('<h1>Jane Public</h1><ul><li><a href="/directory/jane-public/oh/">Ohio (12)</a></li><li><a href="/directory/jane-public/ca/">California</a></li><li><a href="/directory/jane-public/?age=30">30-39</a></li></ul>'
		'<div class="card"><h3>Jane Q Public, Age 38</h3><p>Lives in: Oakland, CA</p><p>Relatives: <a href="/riley-public/1">Riley Public,</a> <a href="/jane-public/the-mother">Jane Public,</a> <a href="/sam-doe/3">Sam Doe</a></p>'
		'<a href="/jane-public/the-listing">VIEW FULL ADDRESS & PHONE</a></div>'
		'<div class="card"><h3><a href="/jane-public/the-other">Jane Public, 71</a></h3><p>Austin, TX</p></div>'),
	'/home-new-tab': _people_page(form('/slow-results', ' target="_blank"')),
	'/home-open': _people_page('<form onsubmit="event.preventDefault(); const w = window.open(\'\', \'_blank\'); w.location.href = \'/slow-results?last=Public\';"><label>First name <input name="first"></label><label>Last name <input name="last"></label><button>Search</button></form>'),
	'/home-away': _people_page(form('/person/moved-away')),  # the site's own address, which sends the visitor on
	'/home-away-tab': _people_page('<form onsubmit="event.preventDefault(); window.open(\'AWAY/partner?fn=\' + this.first.value + \'&ln=\' + this.last.value);"><label>First name <input name="first"></label><label>Last name <input name="last"></label><button>Search</button></form>'),
	# The search answers with nothing anybody can read, and an advertisement comes up: in a tab of its own, or behind a link.
	'/home-ad': _people_page(form('/unreadable').replace('method="get"', 'method="get" onsubmit="window.open(\'https://ads.example/x?c=77\')"')),
	'/home-ad-later': _people_page(form('/unreadable-ad')),
	'/unreadable': _people_page('<h1>Welcome back</h1><p>Our new pages are here.</p>'),
	'/unreadable-ad': _people_page('<h1>Welcome back</h1><p>Our new pages are here.</p><a id="ad" target="_blank" href="https://ads.example/x">Offer</a><script>window.open("https://ads.example/pop"); document.getElementById("ad").click();</script>'),
	'/home-city-away': _people_page('<form onsubmit="event.preventDefault(); window.open(\'AWAY/partner?where=\' + this.city.value.toUpperCase());"><label>First name <input name="first"></label><label>Last name <input name="last"></label><label>City <input name="city"></label><button>Search</button></form>'),
	'/slow-results': _people_page(RESULT),
	'/home-covered': _people_page('<div style="position:fixed;inset:0;background:#fff"><h2>Private search</h2><p>I use this service for my own purposes. I accept the Terms of Use.</p><button>I Accept</button></div>' + form('/slow-results')),
	'/home-certifies': _people_page(form('/slow-results', inside='<p>By clicking "Search" you certify that you have read and agree to our Terms of Use.</p>')),
	# A cookie notice, and a sheet nobody can see, are in nobody's way.
	'/home-cookies': _people_page('<div style="position:fixed;inset:0;opacity:0"><p>I accept the Terms of Use and the FCRA.</p><button>I Agree</button></div>'
		'<div style="position:fixed;bottom:0">We use cookies. By clicking Accept you agree to our cookie policy and terms of use. <button>Accept</button></div>' + form('/slow-results')),
	# One form for the whole page: a tab for people, a button for each search, and a list of states without a name that says so.
	'/home-tabs': _people_page('<form action="/tabs-results"><p><span onclick="show(0)">PHONE</span> <span onclick="show(1)">PEOPLE</span> <span>ADDRESS</span></p>'
		'<div class="t"><input name="phone" type="tel"><input type="submit" name="by" value="Search phone"></div>'
		'<div class="t" style="display:none"><input name="TxtFrstNm" placeholder="First name"><input name="TxtLstNm" placeholder="Last name"><input name="TxtCty" placeholder="City">'
		'<select name="Stt"><option>STATE</option><option>CALIFORNIA</option><option>IOWA</option><option>MAINE</option><option>OHIO</option><option>TEXAS</option><option>UTAH</option></select><input type="submit" name="by" value="Search people"></div></form>'
		'<script>const show = (n) => document.querySelectorAll(".t").forEach((t, i) => { t.style.display = i === n ? "block" : "none"; });</script>'),
	'/tabs-results': _people_page(RESULT),
	# No <form>, and a button that a script listens to. A second search, for phone numbers, stands beside it.
	'/home-loose': _people_page('<div><div><input placeholder="Phone number"><button type="button" onclick="fetch(\'/touched/phone\', {method: \'POST\'})">Search</button></div>'
		'<div><div><input name="first_name" placeholder="First Name"><input name="last_name" placeholder="Last Name"></div><input name="city" placeholder="City"><button type="button">Advanced</button><button type="button" id="go">Search</button></div></div>'
		'<script>document.getElementById("go").onclick = () => { location.href = "/tabs-results?q=" + ["first_name", "last_name", "city"].map((n) => document.querySelector(`[name=${n}]`).value).join("+"); };</script>'),
	'/home-loose-certifies': _people_page('<div><input name="first_name" placeholder="First Name"><input name="last_name" placeholder="Last Name"><button type="button" onclick="location.href=\'/tabs-results\'">Search</button>'
		'<p>By clicking "Search" you certify that you have read and agree to our Terms of Use.</p></div>'),
	# Only what is picked from the lists below the fields is sent. The first entries are other people and another Oakland.
	'/home-picks': _people_page('<form onsubmit="event.preventDefault(); if (this.dataset.who && this.dataset.where) location.href = `/tabs-results?who=${this.dataset.who}&where=${this.dataset.where}`;">'
		'<div><label>First and last name</label><input id="n" name="name"><div class="list" style="display:none"><span>jane publicjr</span><br><span>jane public</span></div></div>'
		'<div><label>City</label><input id="c" name="city"><div class="list" style="display:none"><span>Oakland, NJ</span><br><span>Oakland, CA</span></div></div><button>Search</button></form>'
		'<script>for (const [id, key] of [["n", "who"], ["c", "where"]]) { const f = document.getElementById(id), list = f.nextElementSibling; f.addEventListener("input", () => setTimeout(() => { list.style.display = "block"; }, 300));'
		'list.addEventListener("click", (e) => { f.form.dataset[key] = e.target.innerText; list.style.display = "none"; }); }</script>'),
	# The city was typed, and the page lists the whole country.
	'/home-city': _people_page(form('/whole-country', inside='<label>City <input name="city"></label>').replace('method="get"', 'method="get" onsubmit="event.preventDefault(); location.href=\'/whole-country?name=jane-public\'"')),
	'/whole-country': _people_page(''.join(f'<div class="card"><h3><a href="/person/{i}">Jane Public, {30 + i}</a></h3><p>{c}</p></div>' for i, c in enumerate(['Austin, TX', 'Macon, GA', 'Oakland, CA']))),
}


# Each wording as the real form has it: beside the button, and once in the page below it.
SAID = [*PRESSES[:6], 'By submitting this form you accept our conditions.']
PAGES |= {f'/home-says-{i}': _people_page(form('/slow-results', inside=f'<p>{s}</p>')) for i, s in enumerate(SAID)}
PAGES |= {f'/home-below-{i}': _people_page(form('/slow-results') + f'<footer><p>{s}</p></footer>') for i, s in enumerate(SAID)}
PAGES |= {f'/home-fine-{i}': _people_page(form('/slow-results') + f'<footer><p>{s}</p></footer>') for i, s in enumerate(NOT_PRESSES[:5])}
# The box comes up once something was typed.
PAGES['/home-covers-late'] = PAGES['/home-covered'].replace('position:fixed;', 'display:none;position:fixed;').replace('</body>', '<script>document.querySelector("[name=last]").addEventListener("input", () => { document.querySelector("[style*=fixed]").style.display = "block"; });</script></body>')
PAGES['/home-ticked'] = _people_page(form('/slow-results', inside='<label><input type="checkbox" checked> I agree to the Terms of Use</label>'))

# Somebody without details beside somebody else with some, in the ways lists are built.
NEIGHBOURS = {
	'cards': '<div class="c"><h3>Jane Public</h3><button>View report</button></div><div class="c"><h3>Dana Reed, Age 71</h3><p>Salem, OR</p></div>',
	'one-list': '<h3>Jane Public</h3><button>View report</button><h3>Dana Reed</h3><p>Age 71</p><p>Salem, OR</p>',
	'lines': '<div><p>Jane Public</p><p>View report</p><p>DANA REED, Age 71, Salem, OR</p></div>',
	'other-boxes': '<div><div class="a"><b>Jane Public</b> <button>View report</button></div><div class="b"><span>dana reed, 71</span><br>Salem, OR</div></div>',
	'rows': '<ul><li><span>Jane Public</span> <button>View report</button></li><li>Dana Reed, Age 71, Salem, OR</li></ul>',
}
PAGES |= {f'/beside/{k}': _people_page(f'<h1>2 people</h1><div>{v}</div>') for k, v in NEIGHBOURS.items()}
PAGES |= {
	'/beside/aged': _people_page('<h1>2 people</h1><div class="c"><h3>Jane Public</h3><p>Age 38</p></div><div class="c"><h3>Dana Reed</h3><p>Salem, OR</p><p>Related to: Bo Reed</p></div>'),
	'/beside/aged-flat': _people_page('<h1>2 people</h1><div><p>Jane Public, Age 38</p><p>Dana Reed, Salem, OR, Related to: Bo Reed</p></div>'),
	'/beside/whole': _people_page('<h1>2 people</h1><table><tr><td>Jane Public</td><td>38</td><td>Oakland, CA</td><td>Age 38</td></tr><tr><td>Dana Reed</td><td>Age 71</td><td>Salem, OR</td></tr></table>'),
	# The same for people with a page of their own, without a space between the elements.
	'/links/cards': _people_page('<div><div><h3><a href="/p/jane-public-1">Jane Public</a></h3></div><div><h3><a href="/p/dana-reed-2">Dana Reed</a></h3><p>Age 71</p><p>Salem, OR</p></div></div>'),
	# A long list without a space between its elements, a relative of the same name in every other card.
	'/links/many': _people_page('<div>' + ''.join(f'<div class="c"><h3><a href="/p/jane-public-{i}">Jane Public</a></h3><div>Age {30 + i}</div><div>Lives in Austin, TX</div><div>Relatives</div><a href="/p/riley-public-{i}">Riley Public</a>'
		+ (f'<a href="/p/jane-public-kin-{i}">Jane Public</a>' if i % 2 else '') + '</div>' for i in range(11)) + '</div>'),
	'/links/lines': _people_page('<ul><li><a href="/p/jane-public-1">Jane Public</a></li><li>Dana Reed, 71, Salem, OR</li></ul>'),
	'/links/own': _people_page('<div><div class="c"><h3><a href="/p/jane-public-1">Jane Public</a></h3><p>Age 38</p><p>Lives in Oakland, CA</p><h4>Also known as</h4><p>Jane Doe</p><h4>Relatives</h4><p><a href="/p/riley-public-7">Riley Public</a></p><p><a href="/p/jane-public-8">Jane Public</a></p></div>'
		'<div class="c"><h3><a href="/p/jane-public-2">Jane Public (64)</a></h3><p>Austin, TX</p></div></div><p><a href="/n/jane-public">Jane Public (1,204)</a></p>'),
}


@pytest.fixture
def site(monkeypatch):
	s = start_fixture_site()
	away = s.base_url.replace('127.0.0.1', 'localhost')
	for path, page in PAGES.items():
		monkeypatch.setitem(fixture_site.PAGES, path, page.replace('AWAY', away))
	yield s
	s.close()


async def plain(site, path: str, seconds: int = 60):
	return await run_search(request(site, path).model_copy(update={'useAi': False, 'timeoutSeconds': seconds}), settings())


@pytest.mark.parametrize('path', ['/slow', '/asks'])
async def test_a_site_that_is_still_searching_is_waited_for(site, path):
	began = time.monotonic()
	res = await plain(site, f'{path}?name=Jane%20Public')
	assert res.outcome == 'found', (res.why, res.notes)
	assert [(c.name, c.age, c.locations, c.relatives) for c in res.candidates] == [('Jane Q Public', 38, ['Oakland, CA'], ['Riley Public', 'Sam Doe'])]
	assert site.touched == [] and time.monotonic() - began < 40


async def test_a_site_that_never_finishes_ran_out_of_time(site):
	res = await plain(site, '/endless?name=Jane%20Public', 45)
	assert (res.outcome, res.why) == ('failed', 'timed_out'), res.notes


@pytest.mark.parametrize('path,why', [('/fcra', 'wants_agreement'), ('/email', 'wants_email'), ('/card', 'wants_card'), ('/join', 'wants_account')])
async def test_what_a_site_wants_first_is_named_and_never_given(site, path, why):
	llm = ScriptedSearchLLM([], {'outcome': 'found', 'candidates': [], 'notes': ''})
	res = await run_search(request(site, f'{path}?name=Jane%20Public'), settings(), llm=llm)
	assert (res.outcome, res.why, llm.calls, res.teasers) == ('blocked', why, 0, None), res.notes
	assert site.touched == [] and site.submissions == [] and 'The site wants' in res.notes


@pytest.mark.parametrize('path', ['/home-covered', '/home-certifies'])
async def test_a_search_that_agrees_to_something_is_not_sent(site, path):
	res = await plain(site, path)
	assert (res.outcome, res.why, res.proof.nameSent) == ('blocked', 'wants_agreement', False), res.notes
	assert not any(v.startswith('/slow-results') for v in site.visits)


@pytest.mark.parametrize('path', [f'/home-{where}-{i}' for where in ('says', 'below') for i in range(len(SAID))])
async def test_no_wording_of_an_agreement_is_accepted_by_searching(site, path):
	res = await plain(site, path)
	assert (res.outcome, res.why, res.proof.nameSent) == ('blocked', 'wants_agreement', False), res.notes
	assert not any(v.startswith('/slow-results') for v in site.visits)


@pytest.mark.parametrize('i', range(5))
async def test_what_a_site_says_to_every_visitor_stops_no_search(site, i):
	res = await plain(site, f'/home-fine-{i}')
	assert res.outcome == 'found', (res.why, res.notes)


class Types(ScriptedSearchLLM):
	"""Types the name, whatever the page says, and sends it with Enter or a click."""

	def __init__(self, enter: bool):
		super().__init__([], {'outcome': 'failed', 'candidates': [], 'notes': ''})
		self.enter, self.told = enter, False

	async def ainvoke(self, messages, output_format=None, **kwargs):
		state = '\n'.join(_text_of(m) for m in messages)
		self.told = self.told or 'accepts a legal statement' in state
		at = {m[2]: int(m[1]) for m in re.finditer(r'\[(\d+)\]<input[^>]*?name=(\w+)', state)}
		send = re.findall(r'\[(\d+)\]<button', state)
		if self.calls == 0:
			self.steps = [[{'input': {'index': at['first'], 'text': 'Jane'}}, {'input': {'index': at['last'], 'text': 'Public'}}], [{'send_keys': {'keys': 'Enter'}} if self.enter else {'click': {'index': int(send[-1])}}]]
		return await super().ainvoke(messages, output_format, **kwargs)


async def test_enter_under_a_box_that_wants_an_agreement_sends_nothing(site, monkeypatch):
	# As if code had not seen it: only the guard over the model's keys is left.
	monkeypatch.setattr('app.agent._prepare_search_page', _open_only)
	monkeypatch.setattr('app.agent.read_answer', _says_nothing)
	llm = Types(True)
	await run_search(request(site, '/home-covers-late'), settings(), llm=llm)
	assert llm.told and not any(v.startswith('/slow-results') for v in site.visits)


@pytest.mark.parametrize('enter', [True, False], ids=['enter', 'click'])
@pytest.mark.parametrize('path,sent', [('/home-certifies', False), ('/home-ticked', False), ('/home-says-0', False), ('/home-says-4', False), ('/home-fine-0', True)])
async def test_the_guard_over_the_models_keys_holds_alone(site, monkeypatch, path, sent, enter):
	monkeypatch.setattr('app.agent._prepare_search_page', _open_only)
	monkeypatch.setattr('app.agent.read_answer', _says_nothing)
	llm = Types(enter)
	await run_search(request(site, path), settings(), llm=llm)
	assert llm.told is not sent and any(v.startswith('/slow-results') for v in site.visits) is sent


async def _open_only(session, req, typed=None):
	await session.navigate_to(req.url)
	return True


async def _says_nothing(*args, **kwargs):
	return answer.PageAnswer()


async def test_a_cookie_notice_stands_in_nobodys_way(site):
	res = await plain(site, '/home-cookies')
	assert res.outcome == 'found', (res.why, res.notes)


async def test_people_shown_before_a_wall_are_told_and_are_no_listings(site):
	res = await plain(site, '/teaser?name=Jane%20Public')
	assert (res.outcome, res.why, res.candidates) == ('blocked', 'no_link', []), res.notes
	assert [(t.name, t.age, t.locations, t.relatives) for t in res.teasers] == [('Jane Q Public', 38, ['Oakland, CA'], ['Riley Public', 'Sam Doe']), ('Jane Public', 71, ['Austin, TX'], [])]
	res = await plain(site, '/teaser-fcra?name=Jane%20Public')
	assert (res.outcome, res.why, [t.age for t in res.teasers]) == ('blocked', 'wants_agreement', [38])
	assert 'teasers' not in (await plain(site, '/people/results?name=Jane%20Public')).model_dump()


@pytest.mark.parametrize('path', sorted(NEIGHBOURS))
async def test_a_neighbours_facts_are_nobodys(site, path):
	res = await plain(site, f'/beside/{path}?name=Jane%20Public')
	assert (res.outcome, res.candidates, res.teasers) == ('failed', [], None), res.notes


@pytest.mark.parametrize('path,places', [('aged', []), ('aged-flat', []), ('whole', ['Oakland, CA'])])
async def test_a_teaser_ends_where_its_card_does(site, path, places):
	res = await plain(site, f'/beside/{path}?name=Jane%20Public')
	assert [(t.name, t.age, t.locations, t.relatives) for t in res.teasers] == [('Jane Public', 38, places, [])]


@pytest.mark.parametrize('path', ['cards', 'lines'])
async def test_a_listing_does_not_get_the_facts_of_the_next_one(site, path):
	res = await plain(site, f'/links/{path}?name=Jane%20Public')
	assert not any(c.age or c.locations for c in res.candidates) and not res.teasers, res.candidates


async def test_no_card_of_a_long_list_is_lost(site):
	res = await run_search(request(site, '/links/many?name=Jane%20Public').model_copy(update={'useAi': False, 'timeoutSeconds': 60, 'maxCandidates': 30, 'maxScreenshots': 0}), settings())
	assert sorted(c.age for c in res.candidates) == list(range(30, 41)) and not any('kin' in c.listingUrl for c in res.candidates)


async def test_a_listing_keeps_its_own(site):
	res = await plain(site, '/links/own?name=Jane%20Public')
	assert [(c.listingUrl[-1], c.age, c.locations) for c in res.candidates] == [('1', 38, ['Oakland, CA']), ('2', 64, ['Austin, TX'])]


async def test_a_late_answer_is_waited_for_and_a_decade_is_no_age(site):
	res = await plain(site, '/home-late')
	assert (res.outcome, res.why, [(t.name, t.age) for t in res.teasers or []]) == ('blocked', 'no_link', [('Jane Public', None)]), res.notes


async def test_an_advertisers_people_are_not_the_sites(site):
	res = await plain(site, '/adverts?name=Jane%20Public')
	assert (res.outcome, res.candidates, res.teasers) == ('failed', [], None), res.notes
	assert not any('addclick' in v for v in site.visits)


async def test_an_address_the_site_does_not_have_is_no_answer(site):
	res = await plain(site, '/directory/jane-public/oh/nowhere')
	assert (res.outcome, res.why, res.proof.httpStatus) == ('failed', 'no_answer', 404), res.notes


async def test_lists_and_relatives_are_no_listings(site):
	res = await plain(site, '/directory/jane-public')
	assert [(c.listingUrl.rsplit('/', 1)[1], c.age, c.locations) for c in res.candidates] == [('the-listing', 38, ['Oakland, CA']), ('the-other', 71, ['Austin, TX'])]


@pytest.mark.parametrize('path', ['/home-new-tab', '/home-open'])
async def test_a_new_tab_of_the_site_is_followed(site, path):
	res = await plain(site, path)
	assert res.outcome == 'found' and '/slow-results' in res.finalUrl, (res.why, res.notes)


@pytest.mark.parametrize('path', ['/home-away', '/home-away-tab', '/home-city-away'])
async def test_a_search_is_never_handed_on_to_another_company(site, path):
	res = await plain(site, path)
	assert (res.outcome, res.why) == ('blocked', 'left_site'), res.notes
	assert not any(v.startswith(('/partner', '/person/full')) for v in site.visits)  # the request itself was never made


@pytest.mark.parametrize('path', ['/home-ad', '/home-ad-later'])
async def test_an_advertisement_in_a_tab_does_not_make_a_site_closed(site, path):
	res = await plain(site, path)
	assert (res.outcome, res.why, res.proof.nameSent) == ('failed', 'no_answer', True), res.notes


async def test_a_people_tab_is_opened_and_its_own_button_pressed(site):
	res = await plain(site, '/home-tabs')
	sent = next((v for v in site.visits if v.startswith('/tabs-results')), '')
	assert res.outcome == 'found' and 'TxtLstNm=Public' in sent and 'Stt=CALIFORNIA' in sent and 'by=Search+people' in sent, (sent, res.notes)
	assert 'phone=&' in sent


async def test_a_search_that_is_no_form_is_used(site):
	res = await plain(site, '/home-loose')
	assert res.outcome == 'found' and any(v.startswith('/tabs-results?q=Jane') and 'Public' in v and 'Oakland' in v for v in site.visits), (site.visits, res.notes)
	assert site.touched == []


async def test_a_search_that_is_no_form_and_agrees_to_something_is_not_sent(site):
	res = await plain(site, '/home-loose-certifies')
	assert (res.outcome, res.why, res.proof.nameSent) == ('blocked', 'wants_agreement', False), res.notes
	assert not any(v.startswith('/tabs-results') for v in site.visits)


async def test_the_entry_that_says_what_was_typed_is_picked(site):
	res = await plain(site, '/home-picks')
	sent = next((v for v in site.visits if v.startswith('/tabs-results')), '').replace('%20', ' ')
	assert res.outcome == 'found' and 'who=jane public&' in sent and 'where=Oakland, CA' in sent, (sent, res.notes)


async def test_a_city_the_page_does_not_answer_for_is_not_claimed(site):
	res = await plain(site, '/home-city')
	assert (res.outcome, len(res.candidates), res.proof.searchedPlace) == ('found', 3, None), res.notes


def view(*blocks: str, **over) -> PageView:
	return PageView(**{'url': 'https://people.example/results', 'title': 'People', 'status': 200, 'blocks': tuple((b, True) for b in blocks), **over})


@pytest.mark.parametrize('line,busy', [
	('Searching billions of records', True), ('57%', True), ('Please wait, scanning court records', True), ('We are still searching', True), ('100% private', False),
	('Search anybody by name', False), ('Our reviewers are searching for you all day and every day, and here is a long line about how they do it, which nobody reads anyway', False),
])
def test_what_says_that_a_site_is_still_searching(line, busy):
	assert says_busy(view(line)) is busy


def test_a_page_with_its_own_search_is_no_email_wall():
	email, name = (Field('email', '', 'email'), True), (Field('text', '', 'last name'), True)
	assert answer.asked_first(view('x', wanted=(email,)), True).why == 'wants_email'
	assert answer.asked_first(view('x', wanted=(email, name)), True) is None
	assert answer.asked_first(view('x', wanted=((email[0], False),)), True) is None  # a newsletter in the footer
	assert answer.asked_first(view('x', wanted=(email,)), False) is None
	terms = Accept('I agree', 'I agree to the Terms of Use')
	assert answer.asked_first(view('x', accepts=(terms,)), False) is None  # somewhere on the front page
	assert answer.asked_first(view('x', accepts=(Accept('I agree', 'I agree to the Terms of Use', over=True),)), False).why == 'wants_agreement'


def test_a_place_counts_when_the_page_answers_for_it():
	asked = Place('Canton', 'OH')
	assert answer.place_answered(asked, view(url='https://people.example/jane-public/ohio/canton'), []) == asked
	assert answer.place_answered(asked, view(title='Jane Public in Canton, OH'), []) == asked
	assert answer.place_answered(asked, view(), [['Canton, OH'], ['Akron, OH']]) == asked
	assert answer.place_answered(asked, view(), [['Akron, OH'], ['Dover, OH'], ['Macon, GA']]) == Place('', 'OH')


def test_an_advertisement_is_never_followed():
	assert forbidden_for_search('https://people.example/promo/addclick?r=1') and not forbidden_for_search('https://people.example/person/jane-clicker')
