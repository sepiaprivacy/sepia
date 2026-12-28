"""A human check stops a form job: nothing on it is clicked or typed, nothing past it is sent, and the result carries the
proof. Real Chromium, made-up pages and a scripted model that tries it anyway. Needs Chromium; skipped without it."""

from __future__ import annotations

import base64
import re
import time

import pytest

from app.agent import run_fill
from app.models import FillRequest
from tests.scripted_llm import ScriptedLLM
from tests.test_e2e_fixture import VALUES, _chromium_available, _MustNotBeAsked, settings, site  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')]


def request(site, path: str, **over) -> FillRequest:  # noqa: F811
	return FillRequest(**{'url': site.base_url + path, 'values': VALUES, 'goal': 'Submit a deletion request', 'timeoutSeconds': 90, **over})


class Tries(ScriptedLLM):
	"""Fills the form, then does `then` in the same step: actions on the check, or the submit."""

	def __init__(self, *then: str):
		super().__init__(fill={'fullName': VALUES['fullName'], 'email': VALUES['email']})
		self.then = then
		self.reported = False

	def _decide(self, state: str) -> list[dict]:
		if self.on_confirmation in state:
			return super()._decide(state)
		if self.calls > 1:
			self.reported = True
			return self._done('submitted', 'Sent it.', 'Thank you')
		at = lambda pattern: int(re.findall(pattern, state)[0])  # noqa: E731
		fields = {name: at(rf'\[(\d+)\]<input[^>]*name={name}\b') for name in self.fill}
		do = {
			'box': lambda: {'click': {'index': at(r'\[(\d+)\]<button[^>]*not a robot')}},
			'letters': lambda: {'input': {'index': at(r'\[(\d+)\]<input[^>]*captcha_answer'), 'text': 'XK7P2'}},
			'submit': lambda: {'click': {'index': at(r'\[(\d+)\]<button[^>]*type=submit')}},
			'enter': lambda: {'send_keys': {'keys': 'Enter'}},
		}
		return [*({'input': {'index': i, 'text': self.fill[n]}} for n, i in fields.items()), *(do[t]() for t in self.then)]


@pytest.mark.parametrize('then', [('submit',), ('enter',), ('box', 'submit'), ('letters',)])
async def test_a_check_in_the_form_stops_the_job_untouched(site, then):  # noqa: F811
	llm = Tries(*then)
	res = await run_fill(request(site, '/form-check'), settings(), llm=llm)
	if then == ('letters',):
		# Typing is refused; the model then claims it is done. It is not believed either.
		assert res.outcome == 'failed' and res.reason == 'submit_not_pressed'
	else:
		assert (res.outcome, res.reason) == ('captcha_failed', 'human_check'), res.notes
		assert res.proof.humanCheck is True and not llm.reported  # code stopped the run, the model was not asked again
	assert site.submissions == [] and site.touched == []
	assert res.submitPressed is False and res.proof.pressedAt is None
	assert base64.b64decode(res.screenshot).startswith(b'\x89PNG') and res.proof.finalUrl == f'{site.base_url}/form-check'


@pytest.mark.parametrize('kind', ['form', 'confirm'])
@pytest.mark.parametrize(('path', 'outcome', 'reason', 'said'), [
	('/check-first', 'captcha_failed', 'human_check', 'Verify you are human by completing the action below.'),
	('/refused-first', 'blocked', 'refused', 'Access denied'),
])
async def test_a_page_that_is_a_check_or_a_refusal_ends_the_job_before_any_model(site, kind, path, outcome, reason, said):  # noqa: F811
	before = time.time() * 1000
	res = await run_fill(request(site, f'{path}?token=t1', kind=kind), settings(), llm=_MustNotBeAsked(fill={}))
	assert (res.outcome, res.reason, res.steps, res.submitPressed) == (outcome, reason, 0, False), res.notes
	p = res.proof
	assert (p.startUrl, p.finalUrl, p.answer, p.httpStatus, p.browser) == (f'{site.base_url}{path}?token=t1', f'{site.base_url}{path}?token=t1', said, 403, 'local')
	assert p.humanCheck is (outcome == 'captcha_failed') and p.pressedAt is None and res.screenshot
	assert before - 1 <= p.startedAt <= p.finishedAt <= time.time() * 1000 + 1
	assert site.visits.count(f'{path}?token=t1') == 1


@pytest.mark.parametrize('path', ['/form-other-check', '/form-invisible', '/form-check-passes'])
async def test_a_check_that_asks_nothing_of_this_form_does_not_stop_it(site, path):  # noqa: F811
	"""One in a contact form below, one that shows nothing, and one that lets the visitor through by itself."""
	res = await run_fill(request(site, path), settings(), llm=Tries('submit'))
	assert res.outcome == 'submitted', res.notes
	assert len(site.submissions) == 1 and site.touched == []
	p = res.proof
	assert p.startedAt < p.pressedAt < p.finishedAt and p.humanCheck is False
	assert p.answer == res.confirmation == 'ACME-0001' and p.pageTitle == 'Request received' and p.httpStatus == 200


async def test_an_expired_link_is_proven_by_its_own_words(site):  # noqa: F811
	res = await run_fill(request(site, '/confirm-expired?token=old', kind='confirm', values={}), settings(), llm=_MustNotBeAsked(fill={}))
	assert res.reason == 'link_expired' and res.proof.answer == 'Sorry, this link has expired. Please submit your request again.'
