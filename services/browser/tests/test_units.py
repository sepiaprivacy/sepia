from __future__ import annotations

import asyncio

import pytest

from app.agent import RunFacts, decide_outcome
from app.domains import allowed_domains, host_allowed, registrable_domain
from app.choices import allowed_choices, choice_allowed
from app.evidence import clean, confirmation_sentence, link_expired, quote_on_page
from app.guard import EXCLUDED_ACTIONS, GuardedTools, keys_are_control_keys
from app.meter import Meter, usage_cost
from app.models import FillRequest
from app.prompt import FormReport, allowed_texts, birth_supplied, build_task, value_keys


@pytest.mark.parametrize('url,expected', [
	('https://www.spokeo.com/optout', 'spokeo.com'),
	('https://optout.privacy.example.co.uk/x?y=1', 'example.co.uk'),
	('http://127.0.0.1:8799/form', '127.0.0.1'),
	('http://localhost:8799/form', 'localhost'),
])
def test_registrable_domain(url, expected):
	assert registrable_domain(url) == expected


def test_allowed_domains_cover_site_vendors_and_captcha():
	pats = allowed_domains('https://www.spokeo.com/optout')
	assert '*.spokeo.com' in pats
	assert '*.onetrust.com' in pats and '*.privacy-center.org' in pats
	assert '*.hcaptcha.com' in pats and 'challenges.cloudflare.com' in pats
	assert not any('google.com' == p or p == '*.google.com' for p in pats)


def test_host_allowed():
	form = 'https://www.spokeo.com/optout'
	assert host_allowed('https://help.spokeo.com/thanks', form)
	assert host_allowed('https://privacyportal.onetrust.com/webform/abc', form)
	assert not host_allowed('https://evil-spokeo.com/', form)
	assert not host_allowed('https://www.google.com/search?q=x', form)


@pytest.mark.parametrize('keys,ok', [
	('Enter', True), ('Tab', True), ('Shift+Tab', True), ('Control+a', True), ('Escape', True), ('ArrowDown', True),
	('hello', False), ('a', False), ('1990-01-01', False), ('Jane Doe', False), ('', False),
	# Browser Use types any string that is not one key or one shortcut as text: these would land in the field.
	('Tab Tab Enter', False),
	('0 1 / 0 1 / 1 9 8 0 Tab', False),
	('1 9 8 0 Enter', False),
	# Shift plus a letter is that letter in capitals, one "press" at a time.
	('Shift+J', False), ('Shift+1', False),
	('Control+Shift+a', True), ('Control+hello', False), ('Jane+Enter', False),
])
def test_send_keys_guard(keys, ok):
	assert keys_are_control_keys(keys) is ok


def test_guarded_tools_have_no_upload_or_js():
	tools = GuardedTools({'fullName': 'Jane'})
	names = set(tools.registry.registry.actions)
	for banned in EXCLUDED_ACTIONS:
		assert banned not in names
	assert {'input', 'click', 'done', 'navigate'} <= names


def test_allowed_texts_flatten_lists_and_normalize():
	t = allowed_texts({'a': 'Jane  Doe', 'b': ['x@y.z', ''], 'c': ''})
	assert t == {'jane doe', 'x@y.z'}


def test_task_lists_only_nonempty_values_and_rules():
	req = FillRequest(url='https://x.com/f', goal='Delete my data', values={'fullName': 'Jane', 'city': '', 'otherEmails': []})
	task = build_task(req, 3)
	assert '"fullName": "Jane"' in task and 'city' not in task and 'otherEmails' not in task
	assert 'needs_id' in task and 'captcha_failed' in task and 'ONCE' in task


def test_a_date_of_birth_the_run_was_not_given_is_missing_data_not_an_id_demand():
	req = FillRequest(url='https://x.com/f', goal='Delete my data', values={'fullName': 'Jane Public'})
	task = build_task(req, 3)
	assert birth_supplied(req.values) == (False, False)
	assert 'a date of birth (missing: birth_date) or only a birth year (missing: birth_year): stop with outcome blocked' in task
	assert 'date of birth or birth year: stop with outcome needs_id' not in task
	assert 'this run supplied' not in task


def test_birth_year_supplied_for_this_run_is_given_not_needs_id():
	req = FillRequest(url='https://x.com/f', goal='Delete my data', values={'fullName': 'Jane Public', 'birthYear': '1988'})
	task = build_task(req, 3)
	assert birth_supplied(req.values) == (True, False)
	assert 'this run supplied birthYear' in task
	assert '"birthYear": "1988"' in task
	# Only the year: a form that insists on the full date is missing data, never an ID demand.
	assert 'insists on a full date of birth' in task and 'blocked and missing birth_date' in task


def test_full_date_supplied_for_this_run_is_given_not_needs_id():
	values = {'fullName': 'Jane Public', 'dateOfBirth': '03/14/1988', 'dateOfBirthIso': '1988-03-14', 'birthYear': '1988', 'birthMonth': '03', 'birthDay': '14'}
	task = build_task(FillRequest(url='https://x.com/f', goal='Delete my data', values=values), 3)
	assert birth_supplied(values) == (True, True)
	assert 'a date of birth or birth year: this run supplied it' in task
	# ID numbers, licenses and photos stay needs_id whatever was supplied.
	assert "an ID number, SSN, driver's license or passport number (missing: id_number)" in task
	assert 'document upload (missing: id_document): stop with outcome needs_id' in task


def test_the_task_says_who_is_submitting_from_the_values():
	agent = build_task(FillRequest(url='https://x.com/f', goal='Delete', values={'fullName': 'Jane', 'submitterRole': 'authorized agent'}), 3)
	assert 'authorized agent acting with the consumer' in agent and 'agentName' in agent
	own = build_task(FillRequest(url='https://x.com/f', goal='Delete', values={'fullName': 'Jane', 'submitterRole': 'the consumer (myself)'}), 3)
	assert 'the consumer themself' in own and 'authorized agent' not in own


def test_a_confirmation_link_gets_its_own_instructions():
	task = build_task(FillRequest(url='https://x.com/confirm?t=1', goal='Confirm the request.', values={}, kind='confirm'), 3)
	assert 'opened from the confirmation link' in task and 'do not open\nthe link again' in task
	# Nothing here tells it to hunt for a form or to call a page without one not_found.
	assert 'not_found' not in task and 'Find the privacy request form' not in task
	assert 'expired' in task


def _typed(tools: GuardedTools, text: str) -> str | None:
	return asyncio.run(tools._check_input({'text': text}, None))


def test_guard_types_a_birth_year_only_when_this_run_supplied_it():
	without = GuardedTools({'fullName': 'Jane Public'})
	assert _typed(without, '1988') is not None
	assert _typed(without, '03/14/1988') is not None
	year_only = GuardedTools({'fullName': 'Jane Public', 'birthYear': '1988'})
	assert _typed(year_only, '1988') is None
	assert _typed(year_only, '03/14/1988') is not None  # the year was supplied, not the date
	full = GuardedTools({'fullName': 'Jane Public', 'dateOfBirth': '03/14/1988', 'birthYear': '1988'})
	assert _typed(full, '03/14/1988') is None
	assert _typed(full, '1988') is None
	assert _typed(full, '04/14/1988') is not None


def facts(**over) -> RunFacts:
	base = dict(report=None, timed_out=False, error=None, captcha_on_page=False, final_url_allowed=True, refused_inputs=0)
	base.update(over)
	return RunFacts(**base)


THANKS = 'Thank you, Jane\nYour privacy request has been received. Reference number: ACME-0001.'
FORM_TEXT = 'Acme Data privacy request\nUse this form to ask us to delete your personal information.'


def submitted(confirmation: str = 'Reference number: ACME-0001', **over) -> RunFacts:
	r = FormReport(outcome='submitted', notes='Done.', confirmation=confirmation)
	return facts(**{'report': r, 'page_text': THANKS, 'text_before_submit': FORM_TEXT, 'submit_pressed': True, **over})


def test_submitted_needs_the_confirmation_on_the_final_page():
	d = decide_outcome(submitted())
	assert d.outcome == 'submitted' and d.confirmation == 'Reference number: ACME-0001' and d.reason == ''
	assert 'ACME-0001' in d.notes


@pytest.mark.parametrize(('over', 'reason'), [
	({'confirmation': ''}, 'no_confirmation'),
	({'confirmation': 'Your request number is 99'}, 'confirmation_not_on_page'),
	# Quoting the form's own heading proves nothing: it was there before anything was pressed.
	({'confirmation': 'Thank you, Jane', 'text_before_submit': THANKS}, 'confirmation_not_new'),
	({'submit_pressed': False}, 'submit_not_pressed'),
	({'challenge_on_page': True}, 'human_check_on_page'),
	({'has_screenshot': False}, 'no_screenshot'),
	({'final_url_allowed': False}, 'off_domain'),
])
def test_a_claimed_submit_without_evidence_is_unconfirmed(over, reason):
	over = dict(over)
	confirmation = over.pop('confirmation', 'Reference number: ACME-0001')
	d = decide_outcome(submitted(confirmation, **over))
	assert d.outcome == 'unconfirmed' and d.reason == reason and d.confirmation == ''
	assert 'Not counted as submitted' in d.notes


def test_a_run_that_ended_after_pressing_submit_may_have_been_sent():
	d = decide_outcome(facts(timed_out=True, submit_pressed=True, steps=5))
	assert d.outcome == 'unconfirmed' and d.reason == 'ended_after_submit' and 'Timed out' in d.notes


def test_unfinished_with_captcha_is_captcha_failed():
	d = decide_outcome(facts(captcha_on_page=True, timed_out=True, steps=3))
	assert d.outcome == 'captcha_failed' and 'Timed out' in d.notes
	# Clicks inside a check count as presses, but a check still showing is what stopped the run.
	assert decide_outcome(facts(captcha_on_page=True, challenge_on_page=True, submit_pressed=True, timed_out=True, steps=9)).outcome == 'captcha_failed'
	# A hidden widget left on the page after a press says nothing: the form may have been sent.
	assert decide_outcome(facts(captcha_on_page=True, submit_pressed=True, timed_out=True, steps=9)).outcome == 'unconfirmed'
	# The model never answered: ours, even with a check on the page it never got to.
	assert decide_outcome(facts(captcha_on_page=True, challenge_on_page=True, ours='model_error')).outcome == 'unavailable'


def test_unfinished_is_failed():
	d = decide_outcome(facts(steps=4))
	assert d.outcome == 'failed' and d.reason == 'no_report'
	assert decide_outcome(facts(steps=4, over_cost=True)).reason == 'cost_limit'


@pytest.mark.parametrize(('over', 'reason'), [
	({'ours': 'browser_error', 'error': 'boom'}, 'browser_error'),
	({'ours': 'model_error'}, 'model_error'),
	({'timed_out': True, 'steps': 0}, 'timeout_before_start'),
])
def test_a_failure_on_our_side_is_unavailable_not_the_sites_failure(over, reason):
	d = decide_outcome(facts(**over))
	assert d.outcome == 'unavailable' and d.reason == reason


def test_a_date_of_birth_is_never_an_id_demand():
	# The model calls a date of birth an ID demand: code corrects it from the typed list of what was missing.
	d = decide_outcome(facts(report=FormReport(outcome='needs_id', notes='Wants a date of birth.', missing=['birth_date'])))
	assert d.outcome == 'blocked' and d.reason == 'missing_data' and d.missing == ('birth_date',)
	assert 'birth date' in d.notes
	# With nothing named, there is no evidence of an identity document either.
	assert decide_outcome(facts(report=FormReport(outcome='needs_id', notes='Wants more.'))).outcome == 'blocked'
	real = decide_outcome(facts(report=FormReport(outcome='needs_id', notes='Wants a license photo.', missing=['id_document'])))
	assert real.outcome == 'needs_id' and real.reason == 'id_demanded'


def test_a_confirmation_link_page_is_judged_by_what_it_says():
	said = 'Your request has been confirmed. You can close this window.'
	r = FormReport(outcome='submitted', notes='Confirmed.', confirmation='Your request has been confirmed.')
	assert decide_outcome(facts(report=r, kind='confirm', page_text=said)).outcome == 'submitted'
	# A quote that is on the page but does not say the request is confirmed is not a confirmation.
	plain = FormReport(outcome='submitted', notes='Done.', confirmation='Acme Data privacy')
	d = decide_outcome(facts(report=plain, kind='confirm', page_text='Acme Data privacy centre\nSign in to continue'))
	assert d.outcome == 'unconfirmed' and d.reason == 'page_does_not_confirm'
	dead = decide_outcome(facts(report=FormReport(outcome='failed', notes='Expired.'), kind='confirm', page_text='This link has expired.'))
	assert dead.outcome == 'failed' and dead.reason == 'link_expired'


def test_page_text_reaches_the_customer_without_links_or_numbers():
	planted = 'Removal failed. Call 1-800-555-0199 or visit https://evil.example/fix or evil-site.com/pay, mail help@evil.example'
	out = clean(planted)
	assert 'evil' not in out and '555' not in out and '@' not in out
	assert out.startswith('Removal failed.')
	# A reference number is evidence, not a phone number.
	assert clean('Reference number: ACME-0001, case REQ-2026-000123') == 'Reference number: ACME-0001, case REQ-2026-000123'
	d = decide_outcome(facts(report=FormReport(outcome='blocked', notes=planted, missing=['account'])))
	assert 'evil' not in d.notes and '555' not in d.notes


def test_quotes_and_confirmation_words():
	assert quote_on_page('thank you,  jane', THANKS)
	assert not quote_on_page('OK', 'OK')  # too short to prove anything
	assert confirmation_sentence(THANKS).startswith('Thank you, Jane')
	assert confirmation_sentence('Please confirm your request below') == ''
	assert link_expired('Sorry, this link has expired.') and not link_expired(THANKS)


def test_dropdowns_may_only_be_set_to_the_customers_values_or_to_request_options():
	allowed = allowed_choices({'fullName': 'Jane Public', 'region': 'CA', 'country': 'US'})
	for ok in ('California', 'CA', 'United States', 'USA', 'Delete my personal information', 'Do Not Sell or Share', 'Authorized agent', 'Myself', 'Email', ''):
		assert choice_allowed(ok, allowed), ok
	# A made-up state, birth month, birth year or title is the same as typing a made-up value.
	for bad in ('Texas', 'TX', 'March', '1988', '14', 'Mr.', 'Texas resident', 'Male'):
		assert not choice_allowed(bad, allowed), bad
	born = allowed_choices({'birthYear': '1988', 'birthMonth': '03', 'birthDay': '07'})
	for ok in ('March', 'Mar', '3', '03', '1988', '7', '07'):
		assert choice_allowed(ok, born), ok
	assert not choice_allowed('April', born) and not choice_allowed('1989', born)


class _Node:
	def __init__(self, tag: str, attrs: dict[str, str] | None = None, parent: '_Node | None' = None):
		self.node_name = tag
		self.attributes = attrs or {}
		self.parent_node = parent


class _Session:
	def __init__(self, nodes: dict[int, _Node]):
		self.nodes = nodes

	async def get_element_by_index(self, index: int) -> _Node | None:
		return self.nodes.get(index)


def test_the_captcha_exception_needs_a_captcha_box_not_a_word_on_some_section():
	section = _Node('fieldset', {'id': 'identity-verification', 'class': 'human-answer challenge'})
	widget = _Node('div', {'class': 'h-captcha'})
	session = _Session({
		1: _Node('input', {'name': 'date_of_birth'}, section),  # an ordinary field inside an "identity verification" section
		2: _Node('input', {'name': 'captcha_answer'}),  # says so itself
		3: _Node('input', {'name': 'response'}, widget),  # inside a CAPTCHA widget
		4: _Node('input', {'name': 'verify_phone', 'type': 'tel'}),  # says "verify" but holds personal data
		5: _Node('input', {'id': 'security-code-email'}),
	})
	tools = GuardedTools({'fullName': 'Jane Public'})

	def typed(index: int, text: str = '1988') -> str | None:
		return asyncio.run(tools._check_input({'index': index, 'text': text}, session))

	assert typed(1) is not None
	assert typed(2, 'XK7P2') is None
	assert typed(3, 'XK7P2') is None
	assert typed(4, '5105550100') is not None
	assert typed(5) is not None


def test_the_guard_records_which_values_were_filled_and_whether_a_button_followed():
	async def run() -> GuardedTools:
		session = _Session({1: _Node('input', {'type': 'text'}), 2: _Node('input', {'type': 'checkbox'}), 3: _Node('button'), 4: _Node('select')})
		tools = GuardedTools({'fullName': 'Jane Public', 'email': 'jane@mail.test', 'otherEmails': ['jane@mail.test']})
		tools._note_filled('jane public')
		assert not tools.submit_pressed
		assert not await tools._is_button(2, session) and not await tools._is_button(4, session) and not await tools._is_button(1, session)
		assert await tools._is_button(3, session) and await tools._is_button(None, session)
		await tools._note_press(None)
		assert tools.submit_pressed
		# Typing again means the earlier press was not the submit.
		tools._note_filled('jane@mail.test')
		return tools

	tools = asyncio.run(run())
	assert tools.filled == ['fullName', 'email', 'otherEmails'] and not tools.submit_pressed
	assert value_keys({'a': 'X y', 'b': ['x  Y', '']}) == {'x y': ['a', 'b']}


def test_the_meter_adds_up_cost_from_the_providers_usage():
	class Usage:
		model_extra = {'cost': 0.0123}

	m = Meter(ceiling_usd=0.02)
	assert m.cost_usd is None and not m.over_ceiling
	m.add(1000, 50, usage_cost(Usage()))
	m.add(900, 40, None)  # a call with no cost reported does not reset what is known
	assert (m.prompt_tokens, m.completion_tokens, m.cost_usd, m.calls) == (1900, 90, 0.0123, 2)
	m.add(1, 1, 0.01)
	assert m.over_ceiling
	down = Meter()
	down.failed(RuntimeError('402'))
	assert down.provider_down and not m.provider_down


def test_the_model_client_reads_cost_from_openrouter_and_refuses_data_collection():
	import dataclasses

	from openai.types.chat.chat_completion import ChatCompletion

	from app.agent import make_llm
	from app.config import Settings

	settings = dataclasses.replace(Settings.from_env(), openrouter_api_key='test-key')
	llm = make_llm('vendor/model', settings)
	assert llm.extra_body == {'usage': {'include': True}, 'provider': {'data_collection': 'deny'}}
	assert make_llm('vendor/model', dataclasses.replace(settings, data_collection='allow')).extra_body == {'usage': {'include': True}}
	response = ChatCompletion.model_validate({
		'id': 'gen-1', 'object': 'chat.completion', 'created': 0, 'model': 'vendor/model',
		'choices': [{'index': 0, 'finish_reason': 'stop', 'message': {'role': 'assistant', 'content': '{}'}}],
		'usage': {'prompt_tokens': 1200, 'completion_tokens': 80, 'total_tokens': 1280, 'cost': 0.0042},
	})
	usage = llm._get_usage(response)
	assert usage.prompt_tokens == 1200
	assert (llm.meter.prompt_tokens, llm.meter.completion_tokens, llm.meter.cost_usd, llm.meter.calls) == (1200, 80, 0.0042, 1)
	with pytest.raises(ValueError):
		dataclasses.replace(settings, data_collection='whatever')


@pytest.mark.parametrize(('address', 'private'), [('127.0.0.1', True), ('10.0.0.5', True), ('169.254.169.254', True), ('::1', True), ('93.184.216.34', False)])
def test_resolves_privately(monkeypatch, address, private):
	from app import domains

	monkeypatch.setattr(domains.socket, 'getaddrinfo', lambda *a: [(0, 0, 0, '', (address, 0))])
	assert domains.resolves_privately('https://broker.example/optout') is private


async def test_private_address_is_refused_before_any_browser_starts(monkeypatch):
	import dataclasses

	from app import agent
	from app.config import Settings
	from app.models import SearchInputs, SearchRequest

	monkeypatch.setattr(agent, 'resolves_privately', lambda url: True)
	settings = dataclasses.replace(Settings.from_env(), block_private=True)
	req = SearchRequest(url='https://broker.example/', domains=['broker.example'], inputs=SearchInputs(fullName='Jordan Lee', firstName='Jordan', lastName='Lee'))
	res = await agent.run_search(req, settings, llm=object())
	assert res.outcome == 'failed' and 'public internet' in res.notes
