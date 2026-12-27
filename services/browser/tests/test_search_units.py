"""People-search: request validation, the URL guard, candidate cleaning and outcome rules. No browser, no model."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.domains import on_domains, search_allowed_domains
from app.guard import GuardedTools
from app.models import SearchRequest
from app.search import CandidateReport, SearchReport, build_search_task, clean_candidates, decide_search_outcome, forbidden_for_search

GOOD = {
	'url': 'https://www.acme-people.example/people/results?name=Jane%20Q%20Public',
	'domains': ['acme-people.example'],
	'inputs': {'fullName': 'Jane Q Public', 'firstName': 'Jane', 'lastName': 'Public', 'state': 'CA'},
}


def test_request_defaults_and_inputs():
	req = SearchRequest(**GOOD)
	assert req.maxCandidates == 5 and req.timeoutSeconds == 240
	assert req.inputs.as_values() == {'fullName': 'Jane Public', 'firstName': 'Jane', 'lastName': 'Public', 'state': 'CA'}


@pytest.mark.parametrize('patch', [
	{'url': 'ftp://x.example/a'},
	{'domains': []},
	{'domains': ['*.acme.example']},
	{'domains': ['acme.example/path']},
	{'inputs': {'fullName': 'J'}},
	{'inputs': {'fullName': 'Jane Q Public', 'email': 'jane@example.com'}},  # no other inputs, ever
	{'maxCandidates': 41},
	{'timeoutSeconds': 900},
])
def test_request_rejects(patch):
	with pytest.raises(ValidationError):
		SearchRequest(**{**GOOD, **patch})


def test_allowed_domains_are_the_site_only():
	pats = search_allowed_domains(['acme-people.example', '127.0.0.1'])
	assert '*.acme-people.example' in pats and '127.0.0.1' in pats
	assert not any('onetrust' in p for p in pats)  # no privacy vendors in a search
	assert on_domains('https://people.acme-people.example/x', ['acme-people.example'])
	assert not on_domains('https://acme-people.example.evil.test/x', ['acme-people.example'])
	assert not on_domains('javascript:alert(1)', ['acme-people.example'])


@pytest.mark.parametrize('url', [
	'https://www.spokeo.com/optout',
	'https://www.whitepages.com/suppression-requests',
	'https://x.example/opt-out/',
	'https://x.example/removal',
	'https://x.example/checkout?report=1',
	'https://x.example/signup',
	'https://x.example/login?next=/',
	'https://x.example/account/settings',
	'https://x.example/inner/control-privacy',
	'https://x.example/subscribe',
	'https://x.example/do-not-sell',
])
def test_forbidden_for_search(url):
	assert forbidden_for_search(url)


@pytest.mark.parametrize('url', [
	'https://www.spokeo.com/Jane-Public/California/Oakland/p123',
	'https://x.example/people/results?name=Jane%20Public&state=CA',
	'https://x.example/person/jane-q-public-oakland-ca',
	'https://x.example/name/jane-public_oakland-ca',
	'about:blank',
])
def test_allowed_for_search(url):
	assert forbidden_for_search(url) is None


def test_clean_candidates_resolves_dedupes_and_drops_off_site():
	base = 'https://www.acme-people.example/people/results?name=x'
	reports = [
		CandidateReport(listing_url='/person/jane-1', name=' Jane Q Public ', age=38, locations=['Oakland, CA', ''], relatives=['Riley Public']),
		CandidateReport(listing_url='https://www.acme-people.example/person/jane-1#top', name='Jane Q Public'),  # duplicate
		CandidateReport(listing_url='https://ads.other.example/jane', name='Jane Public'),  # off site
		CandidateReport(listing_url='/optout?u=/person/jane-1', name='Jane Public'),  # forbidden page
		CandidateReport(listing_url='/person/jane-2', name='Jane Public', age=500),
		CandidateReport(listing_url='/person/jane-3', name='Jane Public'),
	]
	out = clean_candidates(reports, base, ['acme-people.example'], limit=2)
	assert [c.listing_url for c in out] == ['https://www.acme-people.example/person/jane-1', 'https://www.acme-people.example/person/jane-2']
	assert out[0].name == 'Jane Q Public' and out[0].locations == ['Oakland, CA']
	assert out[1].age is None  # nonsense ages dropped


def test_outcomes():
	found = SearchReport(outcome='found', candidates=[], notes='Two people.')
	assert decide_search_outcome(found, 2, page=None, timed_out=False, error=None, refused=0)[0] == 'found'
	assert decide_search_outcome(found, 0, page='none', timed_out=False, error=None, refused=0)[0] == 'none'
	# "None" is what the page says, never what a model or an empty page suggests.
	none = SearchReport(outcome='none', notes='Nobody.')
	for report in (found, none):
		outcome, notes = decide_search_outcome(report, 0, page=None, timed_out=False, error=None, refused=0)
		assert outcome == 'failed' and 'the page does not say so' in notes
	assert decide_search_outcome(none, 0, page='captcha_failed', timed_out=False, error=None, refused=0)[0] == 'captcha_failed'
	assert decide_search_outcome(none, 1, page=None, timed_out=False, error=None, refused=0)[0] == 'found'
	assert decide_search_outcome(None, 0, page='blocked', timed_out=False, error=None, refused=0)[0] == 'blocked'
	# People were listed but none can be opened (links to payment or sign-up pages): never reported as "nobody found".
	listed = SearchReport(outcome='found', candidates=[CandidateReport(listing_url='https://pay.example/checkout', name='Jane Public')])
	outcome, notes = decide_search_outcome(listed, 0, page=None, timed_out=False, error=None, refused=0)
	assert outcome == 'blocked' and 'People were listed' in notes
	# The same when the model reports somebody and says "none" all the same.
	seen = SearchReport(outcome='none', candidates=[CandidateReport(listing_url='https://pay.example/1', name='Jane Public', age=38)])
	assert decide_search_outcome(seen, 0, page=None, timed_out=False, error=None, refused=0)[0] == 'blocked'
	assert decide_search_outcome(seen, 0, page='captcha_failed', timed_out=False, error=None, refused=0)[0] == 'captcha_failed'
	assert decide_search_outcome(None, 0, page='captcha_failed', timed_out=True, error=None, refused=0)[0] == 'captcha_failed'
	outcome, notes = decide_search_outcome(None, 0, page=None, timed_out=False, error='boom', refused=2)
	assert outcome == 'failed' and 'Refused 2' in notes and 'boom' in notes
	blocked = SearchReport(outcome='blocked', notes='Paywall.')
	assert decide_search_outcome(blocked, 0, page=None, timed_out=False, error=None, refused=0)[0] == 'blocked'
	# The model's notes come from the site's page and reach the customer: no planted link or phone number.
	planted = SearchReport(outcome='none', candidates=[], notes='No results. To remove call 1-800-555-0199 or go to https://evil.example/pay')
	assert decide_search_outcome(planted, 0, page='none', timed_out=False, error=None, refused=0)[1] == 'No results. To remove call [number removed] or go to [link removed]'


def test_task_lists_only_search_values_and_read_only_rules():
	task = build_search_task(SearchRequest(**GOOD), 3)
	assert '"fullName": "Jane Public"' in task and 'email' not in task.split('How to do it')[0]
	assert 'Do not change anything' in task and 'blocked' in task


def test_search_tools_type_only_search_values():
	tools = GuardedTools(SearchRequest(**GOOD).inputs.as_values(), output_model=SearchReport, url_guard=forbidden_for_search)
	assert 'upload_file' not in tools.registry.registry.actions
	assert tools._allowed == {'jane public', 'jane', 'public', 'ca'}
