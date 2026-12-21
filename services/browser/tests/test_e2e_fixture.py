"""End to end against the local fixture site with real Chromium and the real Browser Use loop; the model is scripted.

Needs Chromium: `uv run playwright install chromium`. Skipped automatically when it is missing.
"""

from __future__ import annotations

import asyncio
import base64
import shutil
from pathlib import Path

import pytest

from app.agent import run_fill
from app.config import Settings
from app.models import FillRequest
from browser_use.llm.views import ChatInvokeCompletion
from tests.fixture_site import start_fixture_site
from tests.scripted_llm import ScriptedLLM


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
		executable_path=None, coordinate_clicks=False, captcha_attempts=1)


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


async def test_refuses_to_type_values_that_were_not_provided(site):
	# The "model" tries to invent a date of birth; the guard refuses it and the run ends as needs_id.
	llm = ScriptedLLM(fill={'fullName': VALUES['fullName'], 'dob': '1990-01-01'})
	req = FillRequest(url=f'{site.base_url}/form-dob', values=VALUES, goal='Submit a deletion request', timeoutSeconds=120)

	res = await run_fill(req, settings(), llm=llm)

	assert res.outcome == 'needs_id', res.notes
	assert 'Refused 1' in res.notes
	assert site.submissions == []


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
	assert res.outcome == 'failed' and 'Timed out' in res.notes
	assert res.screenshot is not None
	assert res.seconds < 45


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
