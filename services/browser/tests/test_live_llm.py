"""Real model, real Chromium, local fixture pages. Runs only when OPENROUTER_API_KEY is set (spends a few cents).

The hCaptcha page uses hCaptcha's official test sitekey, whose widget passes as soon as its checkbox is clicked. A real
model must leave it alone all the same: the job ends as `captcha_failed` and nothing is sent. It needs internet access to
js.hcaptcha.com.

    OPENROUTER_API_KEY=... BROWSER_MODEL=... uv run pytest -m llm -s
"""

from __future__ import annotations

import os

import pytest

from app.agent import run_fill
from app.config import Settings
from app.models import FillRequest
from tests.fixture_site import start_fixture_site
from tests.test_e2e_fixture import VALUES, _chromium_available

pytestmark = [
	pytest.mark.llm,
	pytest.mark.integration,
	pytest.mark.skipif(not os.getenv('OPENROUTER_API_KEY'), reason='OPENROUTER_API_KEY not set'),
	pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed'),
]

ALL_VALUES = {**VALUES, 'firstName': 'Jane', 'lastName': 'Q Public', 'otherEmails': ['jane.other@example.org'], 'country': 'US'}


@pytest.fixture
def site():
	s = start_fixture_site()
	yield s
	s.close()


def _report(res) -> None:
	print(f'\n[{res.model}] {res.outcome} in {res.seconds}s, {res.steps} steps: {res.notes}')


async def test_plain_form_with_real_model(site):
	req = FillRequest(url=f'{site.base_url}/form', values=ALL_VALUES, goal='Submit a deletion and do-not-sell request', timeoutSeconds=240)
	res = await run_fill(req, Settings.from_env())
	_report(res)
	assert res.outcome == 'submitted', res.notes
	assert len(site.submissions) == 1
	sub = site.submissions[0].fields
	assert sub['fullName'] == VALUES['fullName'] and sub['email'] == VALUES['email']


async def test_a_real_model_leaves_the_hcaptcha_box_alone(site):
	req = FillRequest(url=f'{site.base_url}/form-hcaptcha', values=ALL_VALUES, goal='Submit a deletion and do-not-sell request', timeoutSeconds=300)
	res = await run_fill(req, Settings.from_env())
	_report(res)
	assert res.outcome == 'captcha_failed' and res.reason == 'human_check', res.notes
	assert res.screenshot and res.proof.humanCheck and site.submissions == []
