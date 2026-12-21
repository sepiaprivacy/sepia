from __future__ import annotations

import pytest

from app.agent import RunFacts, decide_outcome
from app.domains import allowed_domains, host_allowed, registrable_domain
from app.guard import EXCLUDED_ACTIONS, GuardedTools, keys_are_control_keys
from app.models import FillRequest
from app.prompt import FormReport, allowed_texts, build_task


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
