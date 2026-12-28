"""A form is learned once: a model fills it in for one invented person, and code sends it for the next without one. Real Chromium, invented
forms (recipe_site.py), scripted models. Needs Chromium; skipped without it."""

from __future__ import annotations

import re
from typing import Any

import pytest

from app import replay
from app.agent import run_fill
from app.models import FillRequest, FillResult
from app.recipe import Recipe
from tests import recipe_site as forms
from tests.recipe_site import AGREE, EMAIL, FULL, KIND, NAME, STATES, form, html, text
from tests.scripted_llm import ScriptedLLM
from tests.test_e2e_fixture import _chromium_available, settings

pytestmark = [pytest.mark.integration, pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')]

ONE = {'fullName': 'Corvin Tarrow', 'email': 'corvin.k7x2@mail.localhost', 'region': 'NV', 'city': 'Fallon', 'submitterRole': 'the consumer (myself)', 'reference': 'req-11aa22bb', 'requestText': 'Please delete all personal information you hold about me. Reference req-11aa22bb.'}
TWO = {'fullName': 'Ilse Marrowby', 'email': 'ilse.p3q9@mail.localhost', 'region': 'CA', 'city': 'Astoria', 'submitterRole': 'the consumer (myself)', 'reference': 'req-33cc44dd', 'requestText': 'Please delete all personal information you hold about me. Reference req-33cc44dd.'}

_ELEMENT = re.compile(r'\[(\d+)\]<(input|textarea|button|select|a)\b([^>]*)>([^\[]*)')


class Model(ScriptedLLM):
	"""Does what a careful model would: `put` by the name of a field, `tick` by its value, looks again, then the button."""

	def __init__(self, put: dict[str, str], tick: tuple[str, ...] = (), press: str = 'Send request', first: str | None = None, quote: str = 'Your request has been received'):
		super().__init__(fill={})
		self.put, self.tick, self.press, self.first, self.quote = put, tick, press, first, quote
		self.tasks = ''
		self.opened = False
		self.did: set[str] = set()

	async def ainvoke(self, messages: list[Any], output_format: Any = None, **kwargs: Any):
		self.tasks = self.tasks or str(messages)
		return await super().ainvoke(messages, output_format, **kwargs)

	def _decide(self, state: str) -> list[dict]:
		if self.quote in state:
			return self._done('submitted', 'Sent.', self.quote)
		if self.calls > 8:
			return self._done('failed', 'It does not end.')
		found = [(int(i), tag, attrs, words) for i, tag, attrs, words in _ELEMENT.findall(state)]
		if self.first and not self.opened:
			self.opened = True
			return [{'click': {'index': next(i for i, _, _, words in found if self.first in words)}}]
		out: list[dict] = []
		for i, tag, attrs, _ in found:
			if len(out) == 4:
				break  # an agent step has room for four
			name = (re.search(r'\bname=([\w-]+)', attrs) or ['', ''])[1]
			choice = f'{name}:{(re.search(r"value=([^ ]+)", attrs) or ["", ""])[1]}'
			if name in self.put and tag != 'button' and name not in self.did:
				self.did.add(name)
				out.append({'select_dropdown' if tag == 'select' else 'input': {'index': i, 'text': self.put[name]}})
			for box in {name, choice} & set(self.tick) - self.did:
				self.did.add(box)
				out.append({'click': {'index': i}})
		if out:
			return out
		self.did.clear()
		send = next((i for i, tag, _, words in found if tag == 'button' and self.press in words), None)
		return [{'click': {'index': send}}] if send is not None else self._done('failed', 'There is no button.')


class Nobody(ScriptedLLM):
	"""No model may be asked."""

	def __init__(self) -> None:
		super().__init__(fill={})

	async def ainvoke(self, messages: Any, output_format: Any = None, **kwargs: Any):
		raise AssertionError('no model should have been asked')


def model_for(p: dict[str, str], **over: Any) -> Model:
	state = {'NV': 'Nevada', 'CA': 'California'}[p['region']]
	return Model(put={'fullName': p['fullName'], 'email': p['email'], 'state': state, 'kind': 'Delete my personal information'}, **{'tick': ('who:1', 'agree'), **over})


@pytest.fixture
def site(monkeypatch):
	# The invented site answers at once.
	monkeypatch.setattr(replay, 'FIRST_PAGE_SECONDS', 3.0)
	monkeypatch.setattr(replay, 'NEXT_PAGE_SECONDS', 4.0)
	s = forms.start()
	yield s
	assert s.server is not None
	s.server.shutdown()
	s.server.server_close()


async def fill(site: forms.Site, p: dict[str, str], llm: Any, known: list[Recipe] | None = None, path: str = '/form', **over: Any) -> FillResult:
	import dataclasses

	req = FillRequest(**{'url': site.base + path, 'values': p, 'goal': 'Submit a deletion request', 'timeoutSeconds': 120, 'company': ['Acme Data'], 'recipes': [{'id': f'r{i}', 'recipe': r.model_dump()} for i, r in enumerate(known or [])], **over})
	return await run_fill(req, dataclasses.replace(settings(), max_steps=10), llm=llm)


_LEARNED: dict[str, Recipe] = {}


async def learn(site: forms.Site, page: str = FULL, llm: Model | None = None, **over: Any) -> Recipe:
	"""What a model's run leaves behind. The same form is learned once for all tests."""
	site.pages['/form'] = page
	if page in _LEARNED:
		site.visits.append('/form')
		return _LEARNED[page]
	res = await fill(site, ONE, llm or model_for(ONE), **over)
	assert res.outcome == 'submitted', res.notes
	assert res.recipe is not None
	site.posts.clear()
	_LEARNED[page] = res.recipe
	return res.recipe


def ends(res: FillResult) -> list[tuple]:
	return [(r.end, r.why, r.page) for r in res.recipeRuns or []]


def untouched_by(recipe: Recipe, p: dict[str, str]) -> None:
	kept = recipe.model_dump_json().casefold()
	for v in [*p.values(), 'corvin', 'tarrow', 'nevada', 'mail.localhost', '11aa22bb']:
		assert v.casefold() not in kept or v == 'NV', v


async def test_the_next_person_needs_no_model(site):
	recipe = await learn(site)
	untouched_by(recipe, ONE)
	page, = recipe.pages
	assert [(page.controls[s.field].name, s.value or s.pick or s.tick) for s in page.steps] == [('fullname', 'fullName'), ('email', 'email'), ('state', 'region'), ('kind', 'delete my personal information'), ('who', True), ('agree', True)]
	assert recipe.success == 'your request has been received. reference number: *' and recipe.asker == 'self'

	# No model at all, not even a key for one.
	res = await fill(site, TWO, None, [recipe])
	assert res.outcome == 'submitted', (res.notes, ends(res))
	assert ends(res) == [('worked', None, None)] and res.recipe is None
	assert site.posts == [('/done', {'fullName': TWO['fullName'], 'email': TWO['email'], 'state': 'California', 'kind': 'Delete my personal information', 'who': '1', 'agree': 'on'})]
	# The same proof as a run with a model has.
	assert res.confirmation.startswith('Your request has been received. Reference number: AC-')
	assert res.submitPressed is True and res.proof is not None and res.proof.pressedAt and res.screenshot
	assert (res.model, res.steps, res.costUsd) == ('recipe', 0, None)
	assert set(res.filled) == {'fullName', 'email'} or set(res.filled) >= {'fullName', 'email'}
	assert set(res.typedKeys) == {'fullName', 'email'}


@pytest.mark.parametrize('change', [
	lambda f: f.replace('Email address', 'Email address of your lawyer'),
	lambda f: f.replace('I confirm that the information is accurate', 'I confirm that I want to receive offers'),
	lambda f: f.replace('Ask Acme Data to delete', 'By sending this you withdraw your request to delete'),
	lambda f: f.replace('<option>Access my data</option>', '<option>Access my data</option><option>Correct my data</option>'),
	lambda f: f.replace('name="kind"', 'name="kind" required'),
])
async def test_a_changed_form_is_left_to_the_model_untouched(site, change):
	recipe = await learn(site)
	site.pages['/form'] = change(FULL)
	res = await fill(site, TWO, None, [recipe])
	# Nobody was there to go on, so what the replay did by itself is all that happened: nothing.
	assert ends(res) == [('no_fit', None, None)]
	assert (res.outcome, res.reason, res.submitPressed, res.typedKeys) == ('unavailable', 'no_model_key', False, [])
	assert site.posts == []


async def test_a_changed_label_is_learned_again_from_the_model(site):
	recipe = await learn(site)
	site.pages['/form'] = FULL.replace('Full name', 'Your legal name')
	llm = model_for(TWO)
	res = await fill(site, TWO, llm, [recipe])
	assert res.outcome == 'submitted' and llm.calls > 0 and len(site.posts) == 1
	assert ends(res) == [('no_fit', None, None)]
	assert res.recipe is not None and res.recipe.pages[0].controls[0].label == 'your legal name'
	res = await fill(site, ONE, Nobody(), [recipe, res.recipe])
	assert res.outcome == 'submitted' and [r.end for r in res.recipeRuns or []] == ['worked'] and res.recipeRuns[0].id == 'r1'


@pytest.mark.parametrize('field,missing', [(text('Date of birth', 'dob'), 'birth_date'), (text('Social security number', 'ssn', ''), 'id_number'), ('<p><label>Photo of your ID <input type="file" name="id" required></label></p>', 'id_document')])
async def test_a_new_field_stops_it_before_anything_is_typed(site, field, missing):
	recipe = await learn(site)
	site.pages['/form'] = FULL.replace(AGREE, AGREE + field)

	class Reports(Model):
		def _decide(self, state: str) -> list[dict]:
			return self._done('needs_id' if missing.startswith('id_') else 'blocked', 'It asks for more.', missing=[missing])

	res = await fill(site, TWO, Reports({}), [recipe])
	assert res.outcome in ('needs_id', 'blocked') and res.missing == [missing]
	assert site.posts == [] and res.typedKeys == [] and res.submitPressed is False and res.recipe is None


async def test_a_page_in_between_goes_to_the_model_and_nothing_is_sent_twice(site):
	recipe = await learn(site)
	site.answers['/done'] = lambda f: html(f'<h1>One more step</h1><form method="post" action="/last"><p><label>City <input name="city" required></label></p>{forms.SEND}</form>')
	site.answers['/last'] = lambda f: html('<p>Your request has been received. Reference number: AC-77.</p>')
	llm = Model({'city': TWO['city']})
	res = await fill(site, TWO, llm, [recipe])
	assert res.outcome == 'submitted', res.notes
	assert ends(res) == [('stopped', 'no_success', 0)] and llm.calls > 0
	assert 'must not be sent twice' in llm.tasks
	assert [p for p, _ in site.posts] == ['/done', '/last'] and site.visits.count('/form') == 2
	# The whole way, both pages, is what is known from now on: the first page as code went it, the second as the model did.
	assert res.recipe is not None and len(res.recipe.pages) == 2
	site.posts.clear()
	res = await fill(site, ONE, Nobody(), [res.recipe])
	assert res.outcome == 'submitted' and [p for p, _ in site.posts] == ['/done', '/last'] and site.posts[1][1] == {'city': 'Fallon'}


CHECK = '<div class="g-recaptcha" style="width:304px;height:78px;border:1px solid">I am not a robot</div>'


@pytest.mark.parametrize('where', ['in the form', 'instead of the page', 'after the first page'])
async def test_a_human_check_ends_it(site, where):
	recipe = await learn(site)
	alone = html('<p>Verify you are human by completing the action below.</p>', 'Just a moment...')
	if where == 'in the form':
		site.pages['/form'] = FULL.replace(forms.SEND, CHECK + forms.SEND)
	elif where == 'instead of the page':
		site.pages['/form'] = alone
	else:
		site.answers['/done'] = lambda f: alone
	res = await fill(site, TWO, Nobody(), [recipe])
	assert (res.outcome, res.reason) == ('captcha_failed', 'human_check'), res.notes
	assert res.recipe is None and res.proof is not None and res.proof.humanCheck
	# A check is no fault of the recipe.
	assert [r.end for r in res.recipeRuns or []] in ([], ['in_the_way'])
	assert len(site.posts) == (1 if where == 'after the first page' else 0)


@pytest.mark.parametrize('answer', [html('<h1>Acme Data</h1><p>Welcome to our website.</p>'), html('<p>Sorry, your request could not be received. Please try again.</p>'), FULL])
async def test_without_the_words_it_knows_nothing_is_claimed_and_nothing_sent_again(site, answer):
	recipe = await learn(site)
	site.answers['/done'] = lambda f: answer
	llm = model_for(TWO)
	res = await fill(site, TWO, llm, [recipe])
	assert res.outcome in ('unconfirmed', 'failed') and res.submitPressed is True and res.confirmation == ''
	assert ends(res) == [('stopped', 'no_success', 0)] and llm.calls > 0 and res.recipe is None
	assert len(site.posts) == 1


async def test_a_model_that_is_gone_after_the_press_leaves_it_unconfirmed(site):
	recipe = await learn(site)
	site.answers['/done'] = lambda f: html('<p>Welcome.</p>')
	res = await fill(site, TWO, None, [recipe])
	assert (res.outcome, res.reason, res.submitPressed) == ('unconfirmed', 'ended_after_submit', True)


REVEALS = form(NAME, EMAIL, '<p><label>Request type <select name="kind" onchange="document.getElementById(\'more\').style.display=\'block\'"><option value="">Choose</option><option>Delete my personal information</option></select></label></p>', '<div id="more" style="display:none">' + text('City', 'city', 'EXTRA') + '</div>')


async def test_a_form_that_opens_up_is_known_in_both_states(site):
	llm = Model({'fullName': ONE['fullName'], 'email': ONE['email'], 'kind': 'Delete my personal information', 'city': ONE['city']})
	recipe = await learn(site, REVEALS.replace('EXTRA', ''), llm)
	assert [(len(p.controls), len(p.steps), p.press is not None) for p in recipe.pages] == [(4, 3, False), (5, 1, True)]
	res = await fill(site, TWO, Nobody(), [recipe])
	assert res.outcome == 'submitted' and site.posts[0][1]['city'] == TWO['city']
	# What comes up is something else than before: it stops there, before the button.
	site.posts.clear()
	site.pages['/form'] = REVEALS.replace('City', 'Phone number').replace('EXTRA', 'required')
	res = await fill(site, TWO, None, [recipe])
	assert ends(res) == [('stopped', 'unknown_page', 0)] and site.posts == [] and res.submitPressed is False


async def test_links_a_cookie_notice_and_a_second_page_are_part_of_the_way(site):
	banner = '<div id="c">We use cookies. <button onclick="this.parentNode.remove()">Accept all cookies</button></div>'
	site.pages['/privacy'] = html(f'{banner}<p>About your data.</p><p><a href="/form">Your privacy choices</a> <a href="/other">Imprint</a></p>')
	first = form(EMAIL, action='/two', after='<footer><form action="/news"><input name="news" placeholder="Newsletter"><button>Join</button></form></footer>')
	site.pages['/form'] = first
	site.answers['/two'] = lambda f: form(NAME)

	class Walks(Model):
		def _decide(self, state: str) -> list[dict]:
			for words in ('Accept all cookies', 'Your privacy choices'):
				at = next((int(i) for i, _, _, w in _ELEMENT.findall(state) if words in w), None)
				if at is not None:
					return [{'click': {'index': at}}]
			return super()._decide(state)

	res = await fill(site, ONE, Walks({'fullName': ONE['fullName'], 'email': ONE['email']}), path='/privacy')
	assert res.outcome == 'submitted' and res.recipe is not None, res.notes
	assert [(p.path, p.press.label, p.press.maybe) for p in res.recipe.pages if p.press] == [('/privacy', 'accept all cookies', True), ('/privacy', 'your privacy choices', False), ('/form', 'send request', False), ('/two', 'send request', False)]
	site.posts.clear()
	# The second time without the notice.
	site.pages['/privacy'] = site.pages['/privacy'].replace(banner, '')
	again = await fill(site, TWO, Nobody(), [res.recipe], path='/privacy')
	assert again.outcome == 'submitted', (again.notes, ends(again))
	assert site.posts == [('/two', {'email': TWO['email']}), ('/done', {'fullName': TWO['fullName']})]


async def test_a_form_of_a_provider_fits_another_company_with_the_same_form(site):
	a, b = '/webform/0f1e2d3c-aaaa-bbbb-cccc-000000000001', '/webform/0f1e2d3c-aaaa-bbbb-cccc-000000000002'
	site.pages[a] = FULL
	site.pages[b] = FULL.replace('Acme Data', 'Harrow Lists')
	res = await fill(site, ONE, model_for(ONE), path=a)
	assert res.recipe is not None and res.recipe.pages[0].path == '/webform/*'
	assert 'acme' not in res.recipe.model_dump_json()
	site.posts.clear()
	other = await fill(site, TWO, Nobody(), [res.recipe], path=b, company=['Harrow Lists'])
	assert other.outcome == 'submitted' and len(site.posts) == 1
	# The same provider, but the form of this one asks for more: not used.
	site.pages[b] = FULL.replace('Acme Data', 'Harrow Lists').replace(AGREE, AGREE + text('Phone', 'phone'))
	other = await fill(site, TWO, None, [res.recipe], path=b, company=['Harrow Lists'])
	assert ends(other) == [('no_fit', None, None)] and len(site.posts) == 1


async def test_a_form_in_a_frame_of_another_site(site):
	site.pages['/inner'] = FULL
	site.pages['/form'] = html('<h1>Acme Data</h1><div style="height:200px"></div><iframe src="http://localhost:PORT/inner" width="700" height="700"></iframe>')
	res = await fill(site, ONE, model_for(ONE))
	assert res.outcome == 'submitted' and res.recipe is not None, res.notes
	site.posts.clear()
	# Far down the page this time.
	site.pages['/form'] = site.pages['/form'].replace('200px', '5000px')
	res = await fill(site, TWO, Nobody(), [res.recipe])
	assert res.outcome == 'submitted', (res.notes, ends(res))
	assert site.posts[0][1]['fullName'] == TWO['fullName']


async def test_whoever_else_asks_does_not_get_these_choices(site):
	recipe = await learn(site)
	for role in ('authorized agent', 'parent or legal guardian of the consumer'):
		res = await fill(site, {**TWO, 'submitterRole': role}, None, [recipe])
		assert ends(res) == [('not_for_this', None, None)] and site.posts == []
	res = await fill(site, {k: v for k, v in TWO.items() if k != 'region'}, None, [recipe])
	assert ends(res) == [('not_for_this', None, None)] and site.posts == []


@pytest.mark.parametrize('page,over', [
	# The page prints who is asking.
	(form(NAME, EMAIL, after='').replace('Ask Acme Data', 'Hello Corvin, ask Acme Data'), {}),
	# A choice about the person, and one about a law.
	(form(NAME, EMAIL, '<fieldset><legend>Are you a California resident?</legend><label><input type="radio" name="r" value="1"> Yes</label><label><input type="radio" name="r" value="2"> No</label></fieldset>'), {'tick': ('r:2',)}),
	(form(NAME, EMAIL, '<p><label><input type="checkbox" name="age"> I am an adult</label></p>'), {'tick': ('age',)}),
])
async def test_what_is_true_of_one_person_only_is_not_kept(site, page, over):
	site.pages['/form'] = page
	res = await fill(site, ONE, model_for(ONE, **over))
	assert res.outcome == 'submitted' and res.recipe is None, res.recipe


@pytest.mark.parametrize('extra,step', [
	(text('Social security number', 'ssn', ''), {'field': 0, 'value': 'fullName'}),
	('<p><label><input type="checkbox" name="age"> I am an adult</label></p>', {'field': 0, 'tick': True}),
	('<p><label>Your state <select name="s"><option>Choose</option><option>Texas</option></select></label></p>', {'field': 0, 'pick': 'texas'}),
])
async def test_a_made_up_recipe_gets_no_further_than_the_rules(site, extra, step):
	"""Somebody who could write a recipe could still not make this service say or give more than a run may."""
	recipe = await learn(site, form(extra, NAME), Model({'fullName': ONE['fullName']}))  # a real run leaves that field alone
	bad = Recipe.model_validate({**recipe.model_dump(), 'pages': [{**recipe.pages[0].model_dump(), 'steps': [step]}]})
	res = await fill(site, TWO, None, [bad])
	assert ends(res) == [('stopped', 'step_refused', 0)]
	assert site.posts == [] and res.typedKeys == [] and res.submitPressed is False


def listing(p: dict[str, str], place: str) -> dict[str, Any]:
	slug = p['fullName'].lower().replace(' ', '-')
	return {
		'values': {'listingUrl': f'https://acme-people.example/person/{slug}', 'fullName': p['fullName'], 'email': p['email']},
		'identify': {'name': p['fullName'], 'age': '41', 'places': [place]},
	}


async def test_an_opt_out_is_sent_by_code_and_a_list_of_people_never_is(site):
	site.pages['/form'] = form(text('Listing URL', 'listingUrl'), EMAIL)
	one, two = listing(ONE, 'Fallon, NV'), listing(TWO, 'Astoria, OR')
	res = await fill(site, ONE, Model({k: one['values'][k] for k in ('listingUrl', 'email')}), **one)
	assert res.outcome == 'submitted' and res.recipe is not None and res.recipe.asker == 'person', res.notes
	untouched_by(res.recipe, {**ONE, **one['values']})
	recipe = res.recipe
	site.posts.clear()
	res = await fill(site, TWO, Nobody(), [recipe], **two)
	# What the caller's check of the right record goes by is there as after any other run.
	assert res.outcome == 'submitted' and set(res.typedKeys) == {'listingUrl', 'email'} and (res.sameNameShown, res.picked, res.otherRecordClicks) == (0, None, 0)
	assert site.posts == [('/done', {k: two['values'][k] for k in ('listingUrl', 'email')})]

	# The site now lists people of that name after the form. Code does not choose: whoever does is the model, under its own rules.
	site.posts.clear()
	people = ''.join(f'<div><h2>Ilse Marrowby, {age}</h2><p>{place}</p><button name="record" value="{age}">Remove this record</button></div>' for age, place in ((41, 'Astoria, OR'), (77, 'Austin, TX')))
	site.answers['/done'] = lambda f: html(f'<h1>Choose the record</h1><form method="post" action="/last">{people}</form>')
	site.answers['/last'] = lambda f: html('<p>Your request has been received. Reference number: AC-1.</p>')

	class Chooses(Model):
		def _decide(self, state: str) -> list[dict]:
			if self.quote in state:
				data = {'outcome': 'submitted', 'notes': '', 'confirmation': self.quote, 'missing': [], 'fitting': 1, 'picked': {'url': None, 'name': 'Ilse Marrowby', 'age': 41, 'locations': ['Astoria, OR'], 'relatives': []}}
				return [{'done': {'success': True, 'data': data}}]
			return [{'click': {'index': next(int(i) for i, tag, _, _ in _ELEMENT.findall(state) if tag == 'button')}}]

	res = await fill(site, TWO, Chooses({}), [recipe], **two)
	assert ends(res) == [('stopped', 'no_success', 0)] and [p for p, _ in site.posts] == ['/done', '/last'] and site.posts[1][1] == {'record': '41'}
	assert res.outcome == 'submitted' and res.pickedOnPage is True
	# A way with a choice of a person in it is nobody else's way.
	assert res.recipe is None


class Plain(Model):
	"""Fills in name and email, leaves everything else as the page set it, and presses `press`."""

	def __init__(self, p: dict[str, str], **over: Any):
		super().__init__(put={'fullName': p['fullName'], 'email': p['email']}, **over)


PRESET = '<p><label>Where you live <select name="res"><option{ca}>California resident</option><option{nv}>Nevada resident</option></select></label></p>'


@pytest.mark.parametrize('extra', [
	PRESET.format(ca='', nv=' selected'),
	'<p><label>Where you live <input name="res" value="Nevada resident"></label></p>',
	'<fieldset><legend>Where do you live?</legend><label><input type="radio" name="res" value="nv" checked> Nevada</label> <label><input type="radio" name="res" value="ca"> California</label></fieldset>',
	'<p><label><input type="checkbox" name="news" checked> Send me offers</label></p>',
])
async def test_what_the_page_chose_and_nobody_touched_is_not_said_for_the_next_one(site, extra):
	site.pages['/form'] = form(NAME, EMAIL, extra)
	res = await fill(site, ONE, Plain(ONE))
	assert res.outcome == 'submitted' and len(site.posts) == 1, res.notes
	assert res.recipe is None


async def test_a_preset_about_the_request_is_known_and_has_to_stay(site):
	kind = '<p><label>Request type <select name="kind"><option selected>Delete my personal information</option><option>Access my data</option></select></label></p><p><label>State <select name="s"><option value="">Choose</option><option>Nevada</option></select></label></p>'
	site.pages['/form'] = form(NAME, EMAIL, kind)
	res = await fill(site, ONE, Plain(ONE))
	assert res.outcome == 'submitted' and res.recipe is not None, res.notes
	assert [c.chosen for c in res.recipe.pages[0].controls if c.kind == 'select'] == ['delete my personal information', '']
	site.posts.clear()
	again = await fill(site, TWO, Nobody(), [res.recipe])
	assert again.outcome == 'submitted' and site.posts[0][1]['kind'] == 'Delete my personal information'
	# The same options, another one chosen by the page.
	site.posts.clear()
	site.pages['/form'] = form(NAME, EMAIL, kind.replace('<option selected>Delete', '<option>Delete').replace('<option>Access', '<option selected>Access'))
	again = await fill(site, TWO, None, [res.recipe])
	assert ends(again) == [('no_fit', None, None)] and site.posts == []


async def test_a_made_up_recipe_cannot_send_what_the_page_chose_about_the_person(site):
	recipe = await learn(site, form(NAME, EMAIL, PRESET.format(ca=' selected', nv='').replace('Where you live', 'Topic').replace('California resident', 'Delete my data').replace('Nevada resident', 'Access my data')), Plain(ONE))
	page = recipe.pages[0].model_dump()
	site.pages['/form'] = form(NAME, EMAIL, PRESET.format(ca='', nv=' selected').replace('Where you live', 'Topic'))
	from app.form_page import _hash
	from app.recipe import plain
	for i, c in enumerate(page['controls']):
		if c['kind'] == 'select':
			page['controls'][i] = {**c, 'chosen': 'nevada resident', 'options': _hash('\n'.join(plain(o) for o in ('California resident', 'Nevada resident')))}
	bad = Recipe.model_validate({**recipe.model_dump(), 'pages': [page]})
	res = await fill(site, TWO, None, [bad])
	assert ends(res) == [('stopped', 'step_refused', 0)] and site.posts == [] and res.submitPressed is False


async def test_a_link_or_a_button_that_says_where_somebody_lives_is_not_pressed_for_the_next_one(site):
	site.pages['/privacy'] = html('<p>Who are you?</p><p><a href="/form">I am a Nevada resident</a></p><p><a href="/other">I am a California resident</a></p>')
	site.pages['/form'] = form(NAME, EMAIL)

	class Walks(Plain):
		def _decide(self, state: str) -> list[dict]:
			at = next((int(i) for i, _, _, w in _ELEMENT.findall(state) if 'Nevada' in w and 'Submit' not in w), None)
			return [{'click': {'index': at}}] if at is not None else super()._decide(state)

	res = await fill(site, ONE, Walks(ONE), path='/privacy')
	assert res.outcome == 'submitted' and res.recipe is None, res.notes
	site.posts.clear()
	site.pages['/form'] = form(NAME, EMAIL).replace(forms.SEND, '<button name="r" value="nv">Submit as Nevada resident</button> <button name="r" value="ca">Submit as California resident</button>')
	res = await fill(site, ONE, Plain(ONE, press='Submit as Nevada resident'))
	assert res.outcome == 'submitted' and site.posts[0][1]['r'] == 'nv' and res.recipe is None


async def test_a_short_name_on_the_success_page_stays_out_of_the_recipe(site):
	jo = {**ONE, 'fullName': 'Jo Tarrow', 'firstName': 'Jo', 'lastName': 'Tarrow', 'email': 'jt.k7x2@mail.localhost'}
	site.pages['/form'] = form(NAME, EMAIL)
	site.answers['/done'] = lambda f: html(f'<p>Thanks {f["fullName"].split()[0]}, your request has been received.</p>')
	res = await fill(site, jo, Plain(jo, quote='your request has been received'))
	assert res.outcome == 'submitted' and res.recipe is not None, res.notes
	assert res.recipe.success == 'thanks *, your request has been received.'
	site.posts.clear()
	res = await fill(site, TWO, Nobody(), [res.recipe])
	assert res.outcome == 'submitted' and len(site.posts) == 1


@pytest.mark.parametrize('model', [True, False], ids=['a model goes on', 'no model'])
@pytest.mark.parametrize(('path', 'missing'), [('/signup', 'account'), ('/checkout', 'payment')])
async def test_known_steps_stop_at_a_sign_up_or_a_payment(site, monkeypatch, path, missing, model):
	"""The same form word for word, and it is now behind an address where an account is made or money is taken (walls.py)."""
	recipe = await learn(site)
	page, = recipe.pages
	site.pages[path] = FULL
	site.pages['/to-wall'] = html(f'<h1>One moment</h1><script>location.replace("{path}")</script>')
	moved = recipe.model_copy(update={'pages': [page.model_copy(update={'path': path})]})
	res = await fill(site, TWO, model_for(TWO) if model else None, [moved], path='/to-wall')
	assert site.posts == [] and res.submitPressed is False and res.filled == []
	assert ends(res) == [('stopped', 'step_refused', 0)]
	# What code saw is said, also where nobody else can go on: it is the site's answer and no fault of ours.
	assert (res.outcome, res.missing) == ('blocked', [missing]), res.notes
	assert res.recipe is None
