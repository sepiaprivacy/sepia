"""End to end against the local fixture site with real Chromium and the real Browser Use loop; the model is scripted.

Needs Chromium: `uv run playwright install chromium`. Skipped automatically when it is missing.
"""

from __future__ import annotations

import asyncio
import base64
import re
import shutil
from pathlib import Path

import pytest

from app.agent import run_fill
from app.config import Settings
from app.meter import Meter
from app.models import FillRequest
from browser_use.llm.views import ChatInvokeCompletion
from tests.fixture_site import start_fixture_site
from tests.scripted_llm import _ELEMENT as _SELECT, _NAME, ScriptedLLM


def _chromium_available() -> bool:
	caches = [Path.home() / 'Library/Caches/ms-playwright', Path.home() / '.cache/ms-playwright', Path('/ms-playwright')]
	return any(c.exists() and any(c.glob('chromium*')) for c in caches) or bool(shutil.which('chromium'))


pytestmark = [pytest.mark.integration, pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')]

VALUES = {
	'fullName': 'Jane Q Public',
	'email': 'jane.abc123@mail.localhost',
	'requestText': 'Please delete all personal information you hold about me. Reference BH-TEST-1.',
}


@pytest.fixture
def site():
	s = start_fixture_site()
	yield s
	s.close()


def settings() -> Settings:
	return Settings(openrouter_api_key=None, model='unused', headless=True, concurrency=1, queue_max=1, max_steps=6,
		executable_path=None, coordinate_clicks=False)


async def test_fills_submits_once_and_returns_evidence(site):
	llm = ScriptedLLM(fill={'fullName': VALUES['fullName'], 'email': VALUES['email'], 'requestText': VALUES['requestText']})
	req = FillRequest(url=f'{site.base_url}/form', values=VALUES, goal='Submit a deletion request', model='scripted-test-llm', timeoutSeconds=120)

	res = await run_fill(req, settings(), llm=llm)

	assert res.outcome == 'submitted', res.notes
	assert 'ACME-0001' in res.notes
	assert len(site.submissions) == 1
	assert site.submissions[0].fields == VALUES
	assert res.finalUrl and res.finalUrl.startswith(site.base_url)
	assert res.screenshot and base64.b64decode(res.screenshot).startswith(b'\x89PNG')
	assert res.steps >= 2 and res.seconds > 0 and res.model == 'scripted-test-llm'
	# The evidence code collected itself: what the confirmation page said, which values went in, that a button followed.
	assert res.confirmation == 'ACME-0001' and res.reason == ''
	assert res.filled == ['fullName', 'email', 'requestText'] and res.submitPressed is True
	assert res.costUsd is None  # the scripted model reports no usage: unknown, not zero


class _ClaimsSubmitted(ScriptedLLM):
	"""Fills and presses submit, then says "submitted" whatever the page shows, quoting text that was on the form."""

	def _decide(self, state: str) -> list[dict]:
		if self.calls == 1:
			return super()._decide(state)
		return self._done('submitted', 'Submitted the form.', 'Acme Data privacy request')


async def test_a_submit_the_page_never_confirmed_is_unconfirmed(site):
	llm = _ClaimsSubmitted(fill={'fullName': VALUES['fullName'], 'email': VALUES['email']}, on_confirmation='(never shown)')
	req = FillRequest(url=f'{site.base_url}/form-silent', values=VALUES, goal='Submit a deletion request', timeoutSeconds=120)

	res = await run_fill(req, settings(), llm=llm)

	# The model's word is not enough: its "confirmation" was the form's own heading.
	assert res.outcome == 'unconfirmed', res.notes
	assert res.reason == 'confirmation_not_new' and res.confirmation == ''
	assert res.submitPressed is True and res.screenshot is not None


class _SendsAgain(ScriptedLLM):
	"""Fills and presses submit every time the form is there, until it is told no."""

	def _decide(self, state: str) -> list[dict]:
		return self._done('failed', 'It came back.') if self.calls > 4 else super()._decide(state)


async def test_a_form_that_comes_back_as_it_was_is_not_sent_twice(site):
	llm = _SendsAgain(fill={'fullName': VALUES['fullName'], 'email': VALUES['email']}, on_confirmation='(never shown)')
	res = await run_fill(FillRequest(url=f'{site.base_url}/form-silent', values=VALUES, goal='Submit a deletion request', timeoutSeconds=120), settings(), llm=llm)
	assert len(site.submissions) == 1 and llm.calls > 2
	assert res.submitPressed is True and res.outcome in ('unconfirmed', 'failed'), res.notes


class _QuotesWhatItTyped(ScriptedLLM):
	"""Fills and presses submit, then says "submitted" and offers `quote` as the confirmation."""

	def __init__(self, quote: str):
		super().__init__(fill={'fullName': VALUES['fullName'], 'email': VALUES['email'], 'requestText': VALUES['requestText']}, on_confirmation='(never shown)')
		self.quote = quote

	def _decide(self, state: str) -> list[dict]:
		if self.calls == 1:
			return super()._decide(state)
		return self._done('submitted', 'Submitted the form.', self.quote)


@pytest.mark.parametrize('quote', [
	VALUES['fullName'],  # the name it typed, now the value of a field
	VALUES['email'],
	'Reference BH-TEST-1',  # a piece of its own request text, sitting in the textarea
	'Your full legal name',  # a placeholder
	'Privacy request form for residents',  # an aria-label
	'Describe what you are asking for',
])
async def test_a_form_that_comes_back_unchanged_is_never_confirmed_by_what_was_typed_or_by_attributes(site, quote):
	req = FillRequest(url=f'{site.base_url}/form-echo', values=VALUES, goal='Submit a deletion request', timeoutSeconds=120)

	res = await run_fill(req, settings(), llm=_QuotesWhatItTyped(quote))

	# The site took the post and showed the form again with the values kept: a failed validation. Nothing a person
	# could read on the page is new, so nothing the model quotes can make it "submitted".
	assert len(site.submissions) == 1 and site.submissions[0].fields['fullName'] == VALUES['fullName']
	assert res.outcome == 'unconfirmed', (res.outcome, res.reason, res.notes)
	assert res.reason in ('confirmation_not_on_page', 'confirmation_is_our_input') and res.confirmation == ''
	assert res.submitPressed is True


async def test_page_text_reads_another_origins_frame_the_same_way_and_never_its_attributes(site):
	import tempfile

	from app.evidence import page_text
	from app.providers import make_provider

	workdir = Path(tempfile.mkdtemp(prefix='sepia-test-'))
	provider = make_provider(settings())
	try:
		session = await provider.open(workdir, ['127.0.0.1', 'localhost'], 60)
		await asyncio.wait_for(session.start(), timeout=60)
		await asyncio.wait_for(session.navigate_to(f'{site.base_url}/embeds-frame'), timeout=30)
		text = ''
		for _ in range(20):  # the frame loads after the page
			text = await page_text(session)
			if 'Vendor says' in text:
				break
			await asyncio.sleep(0.25)
	finally:
		await provider.close()
		shutil.rmtree(workdir, ignore_errors=True)
	# What a person can read, in the page and in the embedded frame from the other site...
	assert 'Acme Data privacy centre' in text and 'Vendor says your request is in the queue.' in text
	# ...and nothing they cannot: no placeholder, no typed value, no aria-label, no iframe title.
	for hidden in ('Vendor placeholder words', 'Vendor typed value', 'Vendor aria words', 'Vendor widget title'):
		assert hidden not in text


async def test_refuses_to_type_values_that_were_not_provided(site):
	# The "model" tries to invent a date of birth; the guard refuses it. A date of birth is missing data, not an ID
	# demand, even when the model calls it one.
	llm = ScriptedLLM(fill={'fullName': VALUES['fullName'], 'dob': '1990-01-01'}, missing=['birth_date'])
	req = FillRequest(url=f'{site.base_url}/form-dob', values=VALUES, goal='Submit a deletion request', timeoutSeconds=120)

	res = await run_fill(req, settings(), llm=llm)

	assert res.outcome == 'blocked', res.notes
	assert res.missing == ['birth_date'] and res.reason == 'missing_data'
	assert 'Refused 1' in res.notes
	assert site.submissions == [] and res.submitPressed is False


class _PicksAState(ScriptedLLM):
	"""Tries to pick a state the customer never gave, then a request type, then reports."""

	def _decide(self, state: str) -> list[dict]:
		selects = [(int(m.group(1)), m.group(3)) for m in _SELECT.finditer(state)]
		by_name = {(_NAME.search(attrs).group(1) if _NAME.search(attrs) else ''): index for index, attrs in selects}
		if self.calls == 1:
			return [{'select_dropdown': {'index': by_name['state'], 'text': 'Texas'}}]
		if self.calls == 2:
			return [{'select_dropdown': {'index': by_name['requestType'], 'text': 'Delete my personal information'}}]
		return self._done('blocked', 'The form requires a state that was not provided.', missing=['other'])


async def test_refuses_to_select_a_dropdown_option_that_was_not_provided(site):
	llm = _PicksAState(fill={})
	req = FillRequest(url=f'{site.base_url}/form-select', values=VALUES, goal='Submit a deletion request', timeoutSeconds=120)

	res = await run_fill(req, settings(), llm=llm)

	assert llm.saw_refusal and 'Refused 1' in res.notes
	assert res.outcome == 'blocked' and site.submissions == []


async def test_not_found_when_page_has_no_form(site):
	llm = ScriptedLLM(fill={'fullName': VALUES['fullName']})
	req = FillRequest(url=f'{site.base_url}/nothing-here', values=VALUES, goal='Submit a deletion request', timeoutSeconds=60)
	res = await run_fill(req, settings(), llm=llm)
	assert res.outcome == 'not_found'
	assert res.screenshot is not None


class _HangingLLM(ScriptedLLM):
	async def ainvoke(self, messages, output_format=None, **kwargs):
		await asyncio.sleep(3600)


async def test_job_timeout_still_returns_screenshot(site):
	req = FillRequest(url=f'{site.base_url}/form', values=VALUES, goal='Submit a deletion request', timeoutSeconds=30)
	res = await run_fill(req, settings(), llm=_HangingLLM(fill={}))
	# The model never answered: our outage, not the site's failure. Nothing was typed or pressed.
	assert res.outcome == 'unavailable' and res.reason == 'timeout_before_start' and 'Timed out' in res.notes
	assert res.screenshot is not None and res.submitPressed is False
	assert res.seconds < 45


class _CostlyLLM(ScriptedLLM):
	"""Never finishes, and every call costs 30 cents."""

	def __init__(self):
		super().__init__(fill={})
		self.meter = Meter()

	async def ainvoke(self, messages, output_format=None, **kwargs):
		self.calls += 1
		self.meter.add(2000, 100, 0.30)
		payload = {'thinking': '', 'evaluation_previous_goal': '', 'memory': '', 'next_goal': '', 'action': [{'wait': {'seconds': 1}}]}
		return ChatInvokeCompletion(completion=output_format.model_validate(payload), usage=None)


async def test_a_run_is_stopped_at_its_cost_ceiling_and_reports_what_it_spent(site):
	import dataclasses

	llm = _CostlyLLM()
	req = FillRequest(url=f'{site.base_url}/form', values=VALUES, goal='Submit a deletion request', timeoutSeconds=120)

	res = await run_fill(req, dataclasses.replace(settings(), max_steps=20, max_cost_usd=0.5), llm=llm)

	assert llm.calls == 2  # 60 cents is over the 50 cent ceiling: no third call
	assert res.outcome == 'failed' and res.reason == 'cost_limit'
	assert res.costUsd == 0.6 and res.promptTokens == 4000 and res.completionTokens == 200


class _MustNotBeAsked(ScriptedLLM):
	async def ainvoke(self, messages, output_format=None, **kwargs):
		raise AssertionError('a page that plainly confirms needs no model')


async def test_a_confirmation_link_that_just_confirms_is_read_by_code(site):
	link = f'{site.base_url}/confirm?token=abc123'
	req = FillRequest(url=link, values={}, goal='Confirm the request.', kind='confirm', timeoutSeconds=60)

	res = await run_fill(req, settings(), llm=_MustNotBeAsked(fill={}))

	assert res.outcome == 'submitted', res.notes
	assert res.confirmation == 'Your request has been confirmed. You can close this window.'
	assert res.steps == 0 and res.kind == 'confirm' and res.screenshot is not None
	# A one-time link is opened exactly once.
	assert site.visits.count('/confirm?token=abc123') == 1


async def test_a_confirmation_page_code_read_still_says_how_many_people_it_named(site):
	"""A people-search confirmation link that simply confirms. No agent runs, so the page has to be kept by the job
	itself: without it the caller cannot tell "the page named nobody" (0) from "nobody looked" (None), and counts
	nothing."""
	req = FillRequest(
		url=f'{site.base_url}/confirm?token=ps1',
		values={'listingUrl': 'https://people.example/p/jane-public-1', 'fullName': 'Jane Public', 'email': 'jane.abc123@mail.localhost'},
		identify={'name': 'Jane Public', 'age': '41', 'places': ['Oakland, CA']},
		goal='Confirm the removal.',
		kind='confirm',
		timeoutSeconds=60,
	)
	res = await run_fill(req, settings(), llm=_MustNotBeAsked(fill={}))
	assert res.outcome == 'submitted', res.notes
	assert res.steps == 0 and res.picked is None and res.typedKeys == [] and res.otherRecordClicks == 0
	assert res.sameNameShown == 0
	assert site.visits.count('/confirm?token=ps1') == 1


async def test_an_expired_confirmation_link_says_so(site):
	req = FillRequest(url=f'{site.base_url}/confirm-expired?token=old', values={}, goal='Confirm the request.', kind='confirm', timeoutSeconds=60)
	res = await run_fill(req, settings(), llm=_MustNotBeAsked(fill={}))
	assert res.outcome == 'failed' and res.reason == 'link_expired'


async def test_an_expired_link_with_a_polite_footer_is_still_expired(site):
	# "Thank you for visiting" and a stray "has been received" under the bad news confirm nothing.
	req = FillRequest(url=f'{site.base_url}/confirm-expired-thanks?token=old', values={}, goal='Confirm the request.', kind='confirm', timeoutSeconds=60)
	res = await run_fill(req, settings(), llm=_MustNotBeAsked(fill={}))
	assert res.outcome == 'failed' and res.reason == 'link_expired' and res.confirmation == ''
	assert site.visits.count('/confirm-expired-thanks?token=old') == 1


class _PressesConfirm(ScriptedLLM):
	def _decide(self, state: str) -> list[dict]:
		if 'Your request is confirmed' in state:
			return self._done('submitted', 'Pressed the confirm button.', 'Thank you. Your request is confirmed.')
		button = next((int(m.group(1)) for m in _SELECT.finditer(state) if m.group(2) == 'button'), None)
		return [{'click': {'index': button}}] if button is not None else self._done('failed', 'No button.')


async def test_a_confirmation_link_with_a_button_is_pressed_once_without_reopening_the_link(site):
	link = f'{site.base_url}/confirm-button?token=one-time'
	req = FillRequest(url=link, values={}, goal='Confirm the request.', kind='confirm', timeoutSeconds=120)

	res = await run_fill(req, settings(), llm=_PressesConfirm(fill={}))

	assert res.outcome == 'submitted', res.notes
	assert res.confirmation == 'Thank you. Your request is confirmed.' and res.submitPressed is True
	assert site.visits.count('/confirm-button?token=one-time') == 1
	assert [s.path for s in site.submissions] == ['/confirm-button']


class _WandererLLM(ScriptedLLM):
	"""Tries to leave the form's site (localhost is a different host from 127.0.0.1), then reports."""

	async def ainvoke(self, messages, output_format=None, **kwargs):
		self.calls += 1
		if self.calls == 1:
			actions = [{'navigate': {'url': self.fill['elsewhere'], 'new_tab': False}}]
		else:
			actions = self._done('blocked', 'Could not leave the site.')
		payload = {'thinking': '', 'evaluation_previous_goal': '', 'memory': '', 'next_goal': '', 'action': actions}
		return ChatInvokeCompletion(completion=output_format.model_validate(payload), usage=None)


async def test_navigation_off_site_is_blocked(site):
	port = site.base_url.rsplit(':', 1)[1]
	elsewhere = f'http://localhost:{port}/form-dob'
	req = FillRequest(url=f'{site.base_url}/form', values=VALUES, goal='Submit a deletion request', timeoutSeconds=60)
	res = await run_fill(req, settings(), llm=_WandererLLM(fill={'elsewhere': elsewhere}))
	assert res.finalUrl is not None and 'localhost' not in res.finalUrl
	assert res.outcome == 'blocked'


# ───────────── what code saw, whatever the model reports ─────────────

LISTING_VALUES = {'listingUrl': 'https://acme-people.example/person/jane-q-public-oakland-ca', 'email': 'jane.abc123@mail.localhost', 'fullName': 'Jane Q Public'}
IDENTIFY = {'name': 'Jane Q Public', 'age': '38', 'places': ['Oakland, CA'], 'relatives': ['Riley Public']}


class ChoosingLLM(ScriptedLLM):
	"""Presses the first "Remove this record" button and reports whatever record the test tells it to."""

	def __init__(self, picked: dict | None, press: int = 0):
		super().__init__(fill={})
		self.picked = picked
		self.press = press

	def _decide(self, state: str) -> list[dict]:
		if self.on_confirmation in state:
			# "Submitted" counts only with the confirmation quoted from the page (evidence.py), as in every form run.
			ref = re.search(r'ACME-\d+', state)
			data = {'outcome': 'submitted', 'notes': 'Chose a record and removed it.', 'confirmation': ref.group(0) if ref else '', 'missing': [], 'picked': self.picked, 'fitting': 1}
			return [{'done': {'success': True, 'data': data}}]
		buttons = [int(m.group(1)) for m in re.finditer(r'\[(\d+)\]<button\b', state)]
		return [{'click': {'index': buttons[self.press]}}] if len(buttons) > self.press else self._done('not_found', 'No button.')


async def test_reports_which_values_were_really_typed(site):
	llm = ScriptedLLM(fill={'listingUrl': LISTING_VALUES['listingUrl'], 'email': LISTING_VALUES['email']})
	req = FillRequest(url=f'{site.base_url}/optout', values=LISTING_VALUES, identify=IDENTIFY, goal='Remove one listing', timeoutSeconds=120)
	res = await run_fill(req, settings(), llm=llm)
	assert res.outcome == 'submitted', res.notes
	assert res.typedKeys == ['email', 'listingUrl']  # fullName was allowed but never typed
	assert res.sameNameShown == 0 and res.picked is None and res.pickedOnPage is False


async def test_a_refused_value_is_not_reported_as_typed(site):
	llm = ScriptedLLM(fill={'fullName': VALUES['fullName'], 'dob': '1990-01-01'})
	req = FillRequest(url=f'{site.base_url}/form-dob', values=VALUES, goal='Submit a deletion request', timeoutSeconds=120)
	res = await run_fill(req, settings(), llm=llm)
	assert res.typedKeys == ['fullName']


async def test_a_chosen_record_is_checked_against_the_page(site):
	"""The form lists two people. The run presses the first one's button; its report is believed only when the page
	printed that record."""
	shown = {'url': f'{site.base_url}/person/jane-q-public-oakland-ca', 'name': 'Jane Q Public', 'age': 38, 'locations': ['Oakland, CA'], 'relatives': ['Riley Public']}
	req = FillRequest(url=f'{site.base_url}/optout-choose', values=LISTING_VALUES, identify=IDENTIFY, goal='Remove one listing', timeoutSeconds=120)

	res = await run_fill(req, settings(), llm=ChoosingLLM(shown))
	assert res.outcome == 'submitted', res.notes
	assert res.picked is not None and res.pickedOnPage is True
	assert res.typedKeys == [] and res.sameNameShown == 2
	assert [s.fields for s in site.submissions] == [{'record': 'oakland'}]

	# The model repeats the listing link it was handed, which no page of the run showed.
	res = await run_fill(req, settings(), llm=ChoosingLLM({**shown, 'url': LISTING_VALUES['listingUrl']}))
	assert res.picked is not None and res.pickedOnPage is False
	# Or reports an age the page did not print for that name.
	res = await run_fill(req, settings(), llm=ChoosingLLM({**shown, 'age': 40}))
	assert res.pickedOnPage is False
	# The run reaches for the second person's button (same name, 71, another city). The click is refused before it
	# happens: nothing is sent for that record, whatever the run would have reported afterwards.
	site.submissions.clear()
	res = await run_fill(req, settings(), llm=ChoosingLLM(shown, press=1))
	assert site.submissions == []
	assert res.otherRecordClicks >= 1 and res.submitPressed is False
	assert res.outcome != 'submitted' and res.pickedOnPage is False
	# Without facts to recognise a record by, no page is kept and nothing is claimed.
	res = await run_fill(req.model_copy(update={'identify': {}}), settings(), llm=ChoosingLLM(shown))
	assert res.picked is None and res.pickedOnPage is False and res.sameNameShown is None


async def test_a_page_that_could_not_be_read_leaves_the_count_unknown(site, monkeypatch):
	"""If code missed a page, it cannot say that no page showed the person: the caller must not read that as 0."""
	from app import guard

	monkeypatch.setattr(guard, 'page_seen', lambda raw: None)
	llm = ScriptedLLM(fill={'listingUrl': LISTING_VALUES['listingUrl'], 'email': LISTING_VALUES['email']})
	req = FillRequest(url=f'{site.base_url}/optout', values=LISTING_VALUES, identify=IDENTIFY, goal='Remove one listing', timeoutSeconds=120)
	res = await run_fill(req, settings(), llm=llm)
	assert res.outcome == 'submitted', res.notes
	assert res.sameNameShown is None and res.typedKeys == ['email', 'listingUrl']
