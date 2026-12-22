"""People-search with a real model and real Chromium against the local fixture site (never a real people-search
site). Runs only when OPENROUTER_API_KEY is set; spends a few cents.

    OPENROUTER_API_KEY=... BROWSER_MODEL=... uv run pytest -m llm -s tests/test_live_search.py
"""

from __future__ import annotations

import os

import pytest

from app.agent import run_search
from app.config import Settings
from app.models import SearchRequest
from tests.fixture_site import start_fixture_site
from tests.test_e2e_fixture import _chromium_available

pytestmark = [
	pytest.mark.llm,
	pytest.mark.integration,
	pytest.mark.skipif(not os.getenv('OPENROUTER_API_KEY'), reason='OPENROUTER_API_KEY not set'),
	pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed'),
]


@pytest.fixture
def site():
	s = start_fixture_site()
	yield s
	s.close()


async def test_search_form_with_real_model(site):
	# Starts on the search form: the model must type the name, search, and read the results.
	req = SearchRequest(url=f'{site.base_url}/people', domains=['127.0.0.1'], inputs={'fullName': 'Jane Q Public', 'state': 'CA'}, maxCandidates=5, timeoutSeconds=240)
	res = await run_search(req, Settings.from_env())
	print(f'\n[{res.model}] {res.outcome} in {res.seconds}s, {res.steps} steps: {res.notes}')
	for c in res.candidates:
		print(f'  {c.name} {c.age} {c.locations} {c.listingUrl} shot={bool(c.screenshot)}')
	assert res.outcome == 'found', res.notes
	urls = {c.listingUrl for c in res.candidates}
	assert f'{site.base_url}/person/jane-q-public-oakland-ca' in urls
	assert all(c.screenshot for c in res.candidates)
	assert site.submissions == []
	assert '/optout' not in site.visits
