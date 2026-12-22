from __future__ import annotations

import asyncio

import pytest

from app.agent import RunFacts, decide_outcome
from app.domains import allowed_domains, host_allowed, registrable_domain
from app.guard import EXCLUDED_ACTIONS, GuardedTools, keys_are_control_keys
from app.models import FillRequest
from app.prompt import FormReport, allowed_texts, birth_supplied, build_task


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
	('Enter', True), ('Tab Tab Enter', True), ('Control+a', True), ('Escape', True),
	('hello', False), ('a', False), ('1990-01-01', False), ('Jane Doe', False), ('', False),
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


def test_date_of_birth_is_needs_id_when_the_run_supplied_none():
	req = FillRequest(url='https://x.com/f', goal='Delete my data', values={'fullName': 'Jane Public'})
	task = build_task(req, 3)
	assert birth_supplied(req.values) == (False, False)
	assert 'or a date of birth or birth year: stop with outcome needs_id' in task
	assert 'this run supplied' not in task


def test_birth_year_supplied_for_this_run_is_given_not_needs_id():
	req = FillRequest(url='https://x.com/f', goal='Delete my data', values={'fullName': 'Jane Public', 'birthYear': '1988'})
	task = build_task(req, 3)
	assert birth_supplied(req.values) == (True, False)
	assert 'this run supplied birthYear' in task
	assert '"birthYear": "1988"' in task
	# Only the year: a form that insists on the full date is still needs_id.
	assert 'insists on a full date of birth' in task


def test_full_date_supplied_for_this_run_is_given_not_needs_id():
	values = {'fullName': 'Jane Public', 'dateOfBirth': '03/14/1988', 'dateOfBirthIso': '1988-03-14', 'birthYear': '1988', 'birthMonth': '03', 'birthDay': '14'}
	task = build_task(FillRequest(url='https://x.com/f', goal='Delete my data', values=values), 3)
	assert birth_supplied(values) == (True, True)
	assert 'A date of birth or birth year is NOT one of these here' in task
	# ID numbers, licenses and photos stay needs_id whatever was supplied.
	assert "an ID number, SSN, driver's license, passport, a photo/selfie, or an identity document upload: stop with outcome needs_id" in task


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


def test_outcome_from_report():
	r = FormReport(outcome='submitted', notes='Done.', confirmation='Ref 42')
	outcome, notes = decide_outcome(facts(report=r))
	assert outcome == 'submitted' and 'Ref 42' in notes


def test_submitted_off_site_is_not_trusted():
	r = FormReport(outcome='submitted', notes='Done.')
	assert decide_outcome(facts(report=r, final_url_allowed=False))[0] == 'failed'


def test_unfinished_with_captcha_is_captcha_failed():
	outcome, notes = decide_outcome(facts(captcha_on_page=True, timed_out=True))
	assert outcome == 'captcha_failed' and 'Timed out' in notes


def test_unfinished_is_failed():
	assert decide_outcome(facts(error='boom'))[0] == 'failed'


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
