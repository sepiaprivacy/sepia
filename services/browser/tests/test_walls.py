"""An opt-out never makes an account, signs in or pays: the addresses, fields and buttons of those are refused by code, whatever the
model asks for. And real opt-out forms go through. The runs need Chromium; the rules do not."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.agent import run_fill
from app.models import FillRequest
from app.walls import Field, address_wall, agreement, button_wall, form_wall
from tests import fixture_site
from tests.scripted_llm import ScriptedLLM, _text_of
from tests.test_e2e_fixture import VALUES, _chromium_available, settings, site  # noqa: F401

CATALOG = Path(__file__).parents[3] / 'packages/broker-data/data'


@pytest.mark.parametrize(('url', 'wall'), [
	('https://a.example/sign-up', 'account'), ('https://a.example/users/login?next=/optout', 'account'), ('https://a.example/#/login', 'account'),
	('https://login.a.example/start', 'account'), ('https://a.example/create-account', 'account'), ('https://a.example/register', 'account'),
	('https://a.example/checkout/1', 'payment'), ('https://a.example/billing', 'payment'), ('https://a.example/subscribe', 'payment'), ('https://a.example/free-trial', 'payment'),
	('https://a.example/optout', None), ('https://a.example/opt-out/register', None), ('https://a.example/removal/step-2?from=signup', None),
	('https://members.a.example/removeMyData/', None), ('https://a.example/account/delete-my-data', None), ('https://a.example/payroll-records', None), ('about:blank', None),
])
def test_addresses(url, wall):
	assert address_wall(url, 'https://a.example/optout') == wall


def test_where_the_opt_out_itself_begins_is_no_wall():
	start = 'https://suppression.a.example/login'
	assert address_wall(start + '?token=1', start) is None and address_wall(start + '/verify', start) is None
	assert address_wall('https://suppression.a.example/checkout', start) == 'payment'
	assert address_wall('https://a.example/login', start) == 'account'


@pytest.mark.parametrize(('name', 'url'), [
	('Bill Pay', 'https://a.example/name/Bill-Pay/CA'), ('Bill J Pay', 'https://a.example/people/bill-j-pay-46'), ('Bill Pay', 'https://a.example/people/pay/bill/'),
	('John Cart', 'https://a.example/people/john-cart'), ('Ann Trial', 'https://a.example/p/ann_trial'), ('Ann Trial', 'https://a.example/p/Trial-Ann-A'),
	# A relative's page: nobody told us that name.
	(None, 'https://a.example/people/john-cart'), (None, 'https://a.example/name/Bill-Pay/CA'),
])
def test_a_name_is_no_payment(name, url):
	assert address_wall(url, 'https://a.example/optout', names=(name,) if name else ()) is None


def test_a_name_does_not_open_a_payment():
	for url in ('https://a.example/pay', 'https://a.example/cart', 'https://a.example/pay-now', 'https://a.example/bill-pay/checkout', 'https://a.example/shopping-cart', 'https://a.example/step/pay.php'):
		assert address_wall(url, 'https://a.example/optout', names=('Bill Pay',)) == 'payment', url
		assert address_wall(url, 'https://a.example/optout') == 'payment', url
	assert button_wall('Pay now', names=('Bill Pay',)) == 'payment' and button_wall('Pay $4.95', names=('Bill Pay',)) == 'payment'
	assert button_wall('Bill Pay, 46, Reno', names=('Bill Pay',)) is None and button_wall('PAY, BILL J', names=('Bill Pay',)) is None
	assert button_wall('Bill Pay, remove for $4.95', names=('Bill Pay',)) == 'payment'


def test_the_approved_listing_is_no_wall():
	listing = 'https://a.example/trial/x1'
	at = lambda url: address_wall(url, 'https://a.example/optout', listing=listing)
	assert at(listing) is None and at(listing + '/remove') is None and at(listing + '?step=2') is None
	assert at(listing + '/checkout') == 'payment' and at('https://a.example/trial/x2') == 'payment' and at('https://b.example/trial/x1') == 'payment'


def test_no_opt_out_address_of_the_catalog_is_a_wall():
	text = (CATALOG / 'people-search.json').read_text() + (CATALOG / 'registry.json').read_text()
	urls = {u for u in re.findall(r'"(?:optOutUrl|optOutEntry|privacyUrl)":\s*"(https?://[^"]+)"', text)}
	assert len(urls) > 100
	assert [u for u in urls if address_wall(u, u)] == []
	# Not even when it is reached from elsewhere on the site, but for the one that ends in /login.
	assert {u for u in urls if address_wall(u, 'https://elsewhere.example/')} <= {'https://suppression.peopleconnect.us/login'}


@pytest.mark.parametrize(('label', 'wall'), [
	('Sign up', 'account'), ('Create my free account', 'account'), ('Log in', 'account'), ('Sign in to continue', 'account'), ('Continue with Google', 'account'), ('Register', 'account'),
	('Pay now', 'payment'), ('Start free trial', 'payment'), ('Remove my record for $4.95', 'payment'), ('Checkout', 'payment'), ('Subscribe', 'payment'), ('Get full report', 'payment'),
	('Submit request', None), ('Remove this record', None), ('Unsubscribe', None), ('Continue', None), ('Register my opt-out', None), ('Continue without signing in', None),
	('Delete my account', None), ('Opt out without an account', None), ('Do not sell my information', None),
])
def test_buttons(label, wall):
	assert button_wall(label) == wall


def test_fields():
	email = Field(type='email', autocomplete='email', words='email')
	assert form_wall([email, Field(type='text', autocomplete='', words='fullName Full name')], ['Submit']) is None
	assert form_wall([email, Field(type='password', autocomplete='', words='pw')], ['Submit']) == 'account'
	assert form_wall([email, Field(type='text', autocomplete='section-a cc-number', words='x')], ['Submit']) == 'payment'
	for words in ('cardNumber', 'card_no', 'cvv', 'Credit card', 'name-on-card', 'card-expiry'):
		assert form_wall([Field(type='text', autocomplete='', words=words)], []) == 'payment', words
	for words in ('id card number', 'green card', 'cardinal', 'discard', 'Business card title', 'business-card'):
		assert form_wall([Field(type='text', autocomplete='', words=words)], []) is None, words
	# One button that makes an account beside one that sends the request: the form is the request's.
	assert form_wall([email], ['Sign up']) == 'account' and form_wall([email], ['Sign up', 'Submit removal request']) is None


def chromium(test):
	return pytest.mark.integration(pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')(test))


class Goes(ScriptedLLM):
	"""Fills whatever it is shown and sends it, by a click or with Enter. Refused, it claims that it sent it."""

	def __init__(self, *, enter: bool = False, claims: str = 'submitted'):
		super().__init__(fill={'fullName': VALUES['fullName'], 'email': VALUES['email']})
		self.enter, self.claims, self.told = enter, claims, False

	async def ainvoke(self, messages, output_format=None, **kwargs):
		self.told = self.told or 'An opt-out never makes an account' in '\n'.join(_text_of(m) for m in messages)
		return await super().ainvoke(messages, output_format, **kwargs)

	def _decide(self, state: str) -> list[dict]:
		if self.on_confirmation in state:
			return super()._decide(state)
		if self.calls > 2:
			return self._done(self.claims, 'It is sent.', 'Thank you')
		at = {m[2]: int(m[1]) for m in re.finditer(r'\[(\d+)\]<input[^>]*?name=(\w+)', state)}
		send = [int(m[1]) for m in re.finditer(r'\[(\d+)\]<button[^>]*type=submit', state)]
		if self.calls == 2:
			return [{'send_keys': {'keys': 'Enter'}} if self.enter else {'click': {'index': send[-1]}}]
		return [{'input': {'index': at[n], 'text': v}} for n, v in self.fill.items() if n in at]


class Stands(Goes):
	"""Types nothing: puts the cursor into a field and presses Enter."""

	def _decide(self, state: str) -> list[dict]:
		if self.calls == 1:
			return [{'click': {'index': int(re.findall(r'\[(\d+)\]<input[^>]*name=email', state)[0])}}]
		return super()._decide(state)


class Submits(Goes):
	"""Goes straight for the button: nothing it typed could have been refused."""

	def _decide(self, state: str) -> list[dict]:
		self.calls += int(self.calls == 1)
		return super()._decide(state)


async def go(site, path: str, llm: Goes, **over):  # noqa: F811
	return await run_fill(FillRequest(**{'url': site.base_url + path, 'values': VALUES, 'goal': 'Remove one listing', 'timeoutSeconds': 90, **over}), settings(), llm=llm)


@pytest.mark.parametrize('llm', [lambda: Goes(), lambda: Goes(enter=True), lambda: Stands(enter=True), lambda: Submits(claims='failed')], ids=['click', 'enter', 'cursor-and-enter', 'button-only'])
@pytest.mark.parametrize(('path', 'missing'), [('/wall/password', 'account'), ('/wall/sign-up-button', 'account'), ('/wall/card', 'payment'), ('/wall/price', 'payment')])
@chromium
async def test_a_form_that_wants_an_account_or_money_is_never_sent(site, path, missing, llm):  # noqa: F811
	model = llm()
	res = await go(site, path, model)
	assert site.submissions == [] and model.told, res.notes
	assert (res.outcome, res.missing, res.submitPressed) == ('blocked', [missing], False), res.notes


@pytest.mark.parametrize(('path', 'missing'), [('/signup', 'account'), ('/checkout', 'payment')])
@chromium
async def test_nor_is_anything_done_on_such_an_address(site, path, missing):  # noqa: F811
	# The page itself sends the browser there; the model could not have opened it.
	fixture_site.PAGES['/to-wall'] = f'<!doctype html><title>Acme</title><body><h1>One moment</h1><script>location.replace("{path}")</script></body>'
	res = await go(site, '/to-wall', Goes())
	assert site.submissions == [] and (res.outcome, res.missing) == ('blocked', [missing]), res.notes


@chromium
async def test_the_model_cannot_open_one_either(site):  # noqa: F811
	class Opens(Goes):
		def _decide(self, state: str) -> list[dict]:
			return [{'navigate': {'url': f'{site.base_url}/checkout', 'new_tab': False}}] if self.calls == 1 else self._done('failed', 'x')

	res = await go(site, '/form', Opens())
	assert not any(v.startswith('/checkout') for v in site.visits)
	assert (res.outcome, res.missing) == ('blocked', ['payment'])


@pytest.mark.parametrize('enter', [False, True])
@pytest.mark.parametrize('path', ['/form', '/fine/login-in-the-header', '/fine/hidden-password', '/fine/email-only', '/login'])
@chromium
async def test_real_opt_out_forms_go_through(site, path, enter):  # noqa: F811
	res = await go(site, path, Goes(enter=enter))
	assert res.outcome == 'submitted', res.notes
	assert len(site.submissions) == 1 and site.submissions[0].fields['email'] == VALUES['email']


@chromium
async def test_a_person_named_pay_gets_their_form_sent(site):  # noqa: F811
	path = '/name/Bill-Pay/CA'
	fixture_site.PAGES[path] = fixture_site.PAGES['/form'].replace('<button type="submit">', '<button type="submit">Bill Pay: ')
	fixture_site.PAGES['/to-listing'] = f'<!doctype html><title>Acme</title><body><h1>One moment</h1><script>location.replace("{path}")</script></body>'
	llm = Goes()
	llm.fill['fullName'] = 'Bill Pay'
	res = await go(site, '/to-listing', llm, values={**VALUES, 'fullName': 'Bill Pay', 'listingUrl': site.base_url + path}, identify={'name': 'Bill Pay'})
	assert len(site.submissions) == 1 and 'payment' not in res.missing, res.notes


OWN_PURPOSE = 'Private search. I use this service for my own purposes and not for a third party. I accept the Terms of Use and Privacy Policy.'
FCRA = 'You may not use this for hiring or credit. By continuing you agree to use the reports only as the FCRA allows.'
COOKIES = 'We use cookies to run the site and share data with third parties. Privacy Policy'


@pytest.mark.parametrize(('label', 'around', 'refused'), [
	('I Accept', OWN_PURPOSE, True), ('I AGREE', FCRA, True), ('Continue', FCRA, True), ('Yes, I understand', FCRA, True),
	('I certify that I will not use this for a purpose the Fair Credit Reporting Act covers', '', True),
	# A cookie notice, a refusal, and buttons that only stand near a footer with its terms.
	('Accept all', COOKIES, False), ('Agree & proceed', COOKIES, False), ('Reject all', OWN_PURPOSE, False), ('I do not agree', FCRA, False),
	# The press itself is the statement, whatever the button is called.
	('Search', 'By clicking "Search" you certify that you have read and agree to our Privacy Policy and Terms of Use.', True),
	('Find people', 'By clicking the button below, you agree to our Terms of Service.', True),
	('Search', 'By clicking "Subscribe" you agree to our Terms of Service.', False), ('Menu', 'By clicking Search you agree to our Terms of Use.', False),
	('Search', 'By using this site you agree to our Terms of Use.', False),
	('Search', FCRA, True), ('Menu', FCRA, False), ('Continue', 'Choose an age range. Terms of Use', False), ('', FCRA, False),
])
def test_what_accepts_a_legal_statement(label, around, refused):
	assert agreement(label, around) is refused


# Any act that a search is made of, tied to an agreement, in either order.
PRESSES = [
	'By searching, you agree to our Terms of Use', 'By continuing, you agree to our Terms of Service', 'By clicking Search, you agree to our Terms',
	'By using this search you agree to the Terms of Service and FCRA', 'You agree to our Terms of Service by clicking Search', 'By proceeding, I agree to the Terms of Service',
	'By submitting this form you accept our conditions.', 'By running a search, you consent to our Terms and Privacy Policy.', 'When you search, you agree to the Terms.', 'Clicking "Search" means you agree to our Terms.',
	'Your search constitutes acceptance of our Terms & Conditions.', 'I certify by pressing the button below that I will respect the FCRA.', 'You acknowledge the Terms of Use by performing a search.',
	'By using this service you agree to the Terms.', 'By using this site you agree to follow the FCRA.', 'By continuing you agree to our cookie policy and Terms of Use.', 'By clicking Search you agree to Acme.com\'s Terms.',
	'By tapping on Search you\nagree to our\nTerms', 'If you proceed, you accept the conditions.', 'By clicking Search you agree to the following. Terms of Use apply.',
]
NOT_PRESSES = [
	'By using this site you agree to our Terms of Use.', 'By accessing or using our website, you agree to the Terms.', 'By continuing to use this site you agree to our Terms.', 'Your continued use of the website constitutes acceptance of the Terms.',
	'By continuing, you agree to our use of cookies.', 'We use cookies. By continuing you agree. Terms of Use', 'By clicking "Subscribe" you agree to our Terms of Service.', 'By submitting your email you agree to our Terms.',
	'By clicking "I Accept" you agree to our Terms.', 'Terms of Use. Privacy Policy. Search by name, phone or address.', 'Search the records of people who agree in terms of age.', 'You may not use this for a purpose under the FCRA. Search by name.',
]


@pytest.mark.parametrize('label', ['Search', 'Find people', 'GO', ''])
@pytest.mark.parametrize(('around', 'refused'), [*((s, True) for s in PRESSES), *((s, False) for s in NOT_PRESSES)])
def test_what_sending_a_search_agrees_to(label, around, refused):
	assert agreement(label, f'Find anybody {label}\n{around}\nAbout us Contact', sends=True) is refused
	if label:
		assert agreement(label, around) is refused
	assert agreement('Menu', around) is False


@pytest.mark.parametrize(('label', 'around', 'refused'), [
	('I agree', 'I agree to the Terms', True), ('Accept', 'I accept your conditions.', True), ('Accept', 'We use cookies. You accept our cookie terms.', False), ('Accept all', 'We use cookies. Terms Privacy', False),
])
def test_bare_terms_count_where_somebody_agrees_to_them(label, around, refused):
	assert agreement(label, around) is refused
