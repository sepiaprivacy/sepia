"""BROWSER_PROVIDER=own: browser discovery, the Sepia-only visible profile and its lock, the person-wait tool and the
budget exemption, the guard's refusal to touch a check, and the own-mode prompts.

The unit tests use a fake BrowserSession so no window ever opens. The integration tests (real Chromium, headless)
exercise the challenge detection and `wait_for_person` against the local fixture site."""

from __future__ import annotations

import asyncio
import re
import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from app import agent, guard, providers
from app.config import Settings
from app.guard import GuardedTools, JobBudget
from app.models import FillRequest, SearchRequest
from app.prompt import FormReport, SYSTEM_EXTENSION_OWN, build_task, system_extension
from app.providers import OwnBrowserProvider, find_own_browser, make_provider, own_browser_candidates, own_profile_dir
from app.search import SEARCH_SYSTEM_EXTENSION_OWN, SearchReport, build_search_task, search_system_extension
from tests.test_providers import FakeBrowserSession, base_settings

FILL = {'url': 'https://www.example-broker.com/privacy/optout', 'values': {'fullName': 'Jane Q Public'}, 'goal': 'Submit a deletion request', 'timeoutSeconds': 120}
SEARCH = {'url': 'https://www.acme-people.example/people/results?name=Jane%20Q%20Public', 'domains': ['acme-people.example'], 'inputs': {'fullName': 'Jane Q Public', 'state': 'CA'}}


@pytest.fixture(autouse=True)
def _fresh_own_lock(monkeypatch):
	"""Each test gets its own profile lock, so a failure can never leak it into the next test."""
	monkeypatch.setattr(providers, '_OWN_LOCK', asyncio.Lock())


# ───────────── discovery ─────────────

def test_own_browser_order_macos():
	home = Path('/Users/jane')
	candidates = own_browser_candidates('Darwin', home, {})
	browseros = next(p for p in candidates if p.endswith('BrowserOS.app/Contents/MacOS/BrowserOS'))
	chrome = next(p for p in candidates if 'Google Chrome.app' in p)
	assert find_own_browser(system='Darwin', home=home, env={}, exists=lambda p: p in {chrome, browseros}) == browseros


def test_own_browser_neo_beats_plain_browseros():
	home = Path('/Users/jane')
	candidates = own_browser_candidates('Darwin', home, {})
	neo = next(p for p in candidates if 'BrowserOS neo.app' in p)
	browseros = next(p for p in candidates if p.endswith('BrowserOS.app/Contents/MacOS/BrowserOS'))
	assert find_own_browser(system='Darwin', home=home, env={}, exists=lambda p: p in {neo, browseros}) == neo


def test_own_browser_order_windows_and_linux():
	env = {'LOCALAPPDATA': r'C:\Users\jane\AppData\Local', 'PROGRAMFILES': r'C:\Program Files', 'PROGRAMFILES(X86)': r'C:\Program Files (x86)'}
	win = own_browser_candidates('Windows', Path('C:/Users/jane'), env)
	chrome = next(p for p in win if p.lower().endswith(r'chrome.exe'))
	edge = next(p for p in win if p.lower().endswith(r'msedge.exe'))
	assert find_own_browser(system='Windows', home=Path('C:/Users/jane'), env=env, exists=lambda p: p in {chrome, edge}) == chrome

	linux = own_browser_candidates('Linux', Path('/home/jane'), {})
	chrome_linux = next(p for p in linux if p.endswith('google-chrome'))
	brave = next(p for p in linux if p.endswith('brave-browser'))
	assert find_own_browser(system='Linux', home=Path('/home/jane'), env={}, exists=lambda p: p in {chrome_linux, brave}) == chrome_linux


def test_executable_path_wins_over_discovery():
	assert find_own_browser('/custom/browser', system='Linux', home=Path('/home/jane'), env={}, exists=lambda p: False) == '/custom/browser'


def test_no_browser_found_is_a_clear_error():
	with pytest.raises(providers.ProviderError) as exc:
		find_own_browser(system='Linux', home=Path('/home/jane'), env={}, exists=lambda p: False)
	assert 'BROWSER_EXECUTABLE_PATH' in str(exc.value)


def test_own_profile_dir_default_and_configured(monkeypatch):
	assert own_profile_dir(None) == Path.home() / '.sepia' / 'browser-profile'
	assert own_profile_dir('~/sepia-test-profile') == Path.home() / 'sepia-test-profile'


def test_own_settings_and_provider(monkeypatch):
	monkeypatch.setenv('BROWSER_PROVIDER', 'own')
	monkeypatch.setenv('BROWSER_OWN_PROFILE_DIR', '~/sepia-profile')
	monkeypatch.setenv('BROWSER_PERSON_WAIT_SECONDS', '240')
	settings = Settings.from_env()
	assert settings.provider == 'own'
	assert settings.own_profile_dir == '~/sepia-profile'
	assert settings.person_wait_seconds == 240
	assert isinstance(make_provider(settings), OwnBrowserProvider)


def test_person_wait_seconds_has_a_floor(monkeypatch):
	monkeypatch.setenv('BROWSER_PERSON_WAIT_SECONDS', '1')
	assert Settings.from_env().person_wait_seconds == 10


# ───────────── profile and lock ─────────────

async def test_own_provider_uses_separate_visible_profile(tmp_path, monkeypatch):
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	profile_dir = tmp_path / 'sepia-profile'
	settings = base_settings(provider='own', executable_path='/opt/fake/chrome', own_profile_dir=str(profile_dir))
	provider = OwnBrowserProvider(settings)
	session = await provider.open(tmp_path, ['*.broker.example'], 300)
	try:
		profile = session.browser_profile
		assert profile.headless is False  # visible: the person must be able to pass a check
		assert profile.executable_path == '/opt/fake/chrome'
		assert str(profile.user_data_dir) == str(profile_dir)  # Sepia's own profile, not the person's
		assert str(profile.user_data_dir) != str(tmp_path / 'profile')
		assert profile.accept_downloads is False and profile.cdp_url is None
		assert profile.allowed_domains == ['*.broker.example']
	finally:
		await provider.close()


async def test_own_provider_headless_override_for_tests(tmp_path, monkeypatch):
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	settings = base_settings(provider='own', executable_path='/opt/fake/chrome', own_profile_dir=str(tmp_path / 'p'))
	provider = OwnBrowserProvider(settings, headless=True)
	session = await provider.open(tmp_path, ['*.broker.example'], 300)
	try:
		assert session.browser_profile.headless is True
	finally:
		await provider.close()


async def test_own_profile_is_serialized_by_a_lock(tmp_path, monkeypatch):
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	settings = base_settings(provider='own', executable_path='/opt/fake/chrome', own_profile_dir=str(tmp_path / 'p'))
	first = OwnBrowserProvider(settings)
	second = OwnBrowserProvider(settings)
	await first.open(tmp_path, ['*.broker.example'], 300)
	try:
		with pytest.raises(TimeoutError):
			await asyncio.wait_for(second.open(tmp_path, ['*.broker.example'], 300), timeout=0.1)
	finally:
		await first.close()
	await asyncio.wait_for(second.open(tmp_path, ['*.broker.example'], 300), timeout=2)
	await second.close()


async def test_own_provider_releases_the_lock_when_discovery_fails(tmp_path, monkeypatch):
	monkeypatch.setattr(providers, 'BrowserSession', FakeBrowserSession)
	settings = base_settings(provider='own', executable_path=None, own_profile_dir=str(tmp_path / 'p'))
	monkeypatch.setattr(providers, 'find_own_browser', lambda *a, **k: (_ for _ in ()).throw(providers.ProviderError('none')))
	provider = OwnBrowserProvider(settings)
	with pytest.raises(providers.ProviderError):
		await provider.open(tmp_path, ['*.broker.example'], 300)
	monkeypatch.setattr(providers, 'find_own_browser', lambda *a, **k: '/opt/fake/chrome')
	await asyncio.wait_for(provider.open(tmp_path, ['*.broker.example'], 300), timeout=2)
	await provider.close()


# ───────────── wait_for_person and the budget ─────────────

class _Action:
	def __init__(self, data: dict):
		self._data = data

	def model_dump(self, **kwargs):
		return self._data


async def test_wait_for_person_tool_only_exists_in_own_mode():
	assert 'wait_for_person' in GuardedTools({}, own_mode=True).registry.registry.actions
	assert 'wait_for_person' not in GuardedTools({}).registry.registry.actions


async def test_wait_for_person_returns_when_the_check_clears(monkeypatch):
	monkeypatch.setattr(guard, 'bring_to_front', lambda *a, **k: _noop())
	monkeypatch.setattr(guard, 'notify_person', lambda *a, **k: None)
	monkeypatch.setattr(guard, '_PERSON_POLL_SECONDS', 0.01)
	calls = {'n': 0}

	async def challenge(session):
		calls['n'] += 1
		return calls['n'] < 3

	monkeypatch.setattr(guard, 'challenge_present', challenge)
	budget = JobBudget(60)
	tools = GuardedTools({}, own_mode=True, person_wait_seconds=10, budget=budget)
	res = await tools.wait_for_person(SimpleNamespace())
	assert res.error is None and 'gone' in (res.extracted_content or '')
	assert budget.person_waiting is False
	assert calls['n'] == 3


async def test_wait_for_person_times_out(monkeypatch):
	monkeypatch.setattr(guard, 'bring_to_front', lambda *a, **k: _noop())
	monkeypatch.setattr(guard, 'notify_person', lambda *a, **k: None)
	monkeypatch.setattr(guard, '_PERSON_POLL_SECONDS', 0.01)
	monkeypatch.setattr(guard, 'challenge_present', lambda session: _true())
	budget = JobBudget(60)
	tools = GuardedTools({}, own_mode=True, person_wait_seconds=0, budget=budget)
	res = await tools.wait_for_person(SimpleNamespace())
	assert res.error and 'captcha_failed' in res.error
	assert budget.person_waiting is False


async def test_waiting_does_not_count_against_the_budget():
	budget = JobBudget(0.3)

	async def work():
		budget.start_wait()
		await asyncio.sleep(0.5)
		budget.finish_wait(0.5)
		return 'ok'

	assert await agent._run_with_budget(work(), budget) == 'ok'


async def test_the_budget_still_times_out_work_that_does_not_wait():
	budget = JobBudget(0.2)
	with pytest.raises(TimeoutError):
		await agent._run_with_budget(asyncio.sleep(0.6), budget)


# ───────────── guard refuses clicks inside a check ─────────────

async def test_guard_refuses_clicks_during_a_check(monkeypatch):
	async def base_act(self, action, browser_session=None, *a, **k):
		return guard.ActionResult(extracted_content='base')

	monkeypatch.setattr(guard.Tools, 'act', base_act)
	monkeypatch.setattr(guard, 'challenge_present', lambda session: _true())
	tools = GuardedTools({}, own_mode=True)
	res = await tools.act(_Action({'click': {'index': 1}}), SimpleNamespace())
	assert res.error and 'human check' in res.error
	assert tools.blocked_inputs == 1


async def test_guard_allows_clicks_when_there_is_no_check(monkeypatch):
	async def base_act(self, action, browser_session=None, *a, **k):
		return guard.ActionResult(extracted_content='base')

	monkeypatch.setattr(guard.Tools, 'act', base_act)
	monkeypatch.setattr(guard, 'challenge_present', lambda session: _false())
	tools = GuardedTools({}, own_mode=True)
	res = await tools.act(_Action({'click': {'index': 1}}), SimpleNamespace())
	assert res.extracted_content == 'base' and tools.blocked_inputs == 0


class _CaptchaNode:
	def __init__(self):
		self.attributes = {'class': 'g-recaptcha', 'id': 'captcha-box'}
		self.parent_node = None


class _CaptchaSession:
	async def get_element_by_index(self, index):
		return _CaptchaNode()


async def test_guard_refuses_typing_into_a_check_in_every_mode():
	params = {'text': '1234', 'index': 0}
	stop = await GuardedTools({})._check_input(params, _CaptchaSession())
	assert stop and 'captcha_failed' in stop and 'wait_for_person' not in stop
	refusal = await GuardedTools({}, own_mode=True)._check_input(params, _CaptchaSession())
	assert refusal and 'wait_for_person' in refusal


# ───────────── prompts ─────────────

def _told(own_mode: bool) -> list[str]:
	"""Everything the model is told, for each kind of job."""
	fill = FillRequest(**FILL)
	texts = [build_task(fill, own_mode), build_task(fill.model_copy(update={'kind': 'confirm'}), own_mode), build_search_task(SearchRequest(**SEARCH), own_mode)]
	return [*texts, system_extension(own_mode), search_system_extension(own_mode)]


def test_no_prompt_tells_a_model_to_complete_a_human_check():
	schemas = [str(m.model_json_schema()) for m in (FormReport, SearchReport)]
	for text in (*_told(False), *_told(True), *schemas):
		assert not re.search(r"complete\s+(?:it|the (?:check|captcha))|matching tile|click its checkbox|attempts|like a person|'solved'|get through", text, re.I), text


def test_every_prompt_says_to_leave_the_check_alone_and_stop():
	for text in _told(False):
		said = ' '.join(text.split())
		assert 'not click it, do not type into it' in said and 'outcome captcha_failed' in said and 'wait_for_person' not in said


def test_own_prompts_hand_the_check_to_the_person():
	for text in _told(True):
		assert 'wait_for_person' in text
	assert 'passed by the person' in SYSTEM_EXTENSION_OWN and 'passed by the person' in SEARCH_SYSTEM_EXTENSION_OWN


# ───────────── integration: real Chromium, headless ─────────────

def _chromium_available() -> bool:
	caches = [Path.home() / 'Library/Caches/ms-playwright', Path.home() / '.cache/ms-playwright', Path('/ms-playwright')]
	return any(c.exists() and any(c.glob('chromium*')) for c in caches) or bool(shutil.which('chromium'))


integration = pytest.mark.integration
requires_chromium = pytest.mark.skipif(not _chromium_available(), reason='no Chromium installed')


def _settings() -> Settings:
	return Settings(openrouter_api_key=None, model='unused', headless=True, concurrency=1, queue_max=1, max_steps=6,
		executable_path=None, coordinate_clicks=False)


@pytest.fixture
def site():
	from tests.fixture_site import start_fixture_site

	s = start_fixture_site()
	yield s
	s.close()


async def _open(site, tmp_path):
	provider = providers.LocalBrowserProvider(_settings())
	session = await provider.open(tmp_path, ['127.0.0.1'], 120)
	await asyncio.wait_for(session.start(), timeout=60)
	return provider, session


@integration
@requires_chromium
async def test_challenge_detected_then_clears(site, tmp_path, monkeypatch):
	monkeypatch.setattr(guard, 'bring_to_front', lambda *a, **k: _noop())
	monkeypatch.setattr(guard, 'notify_person', lambda *a, **k: None)
	monkeypatch.setattr(guard, '_PERSON_POLL_SECONDS', 0.1)
	provider, session = await _open(site, tmp_path)
	try:
		await session.navigate_to(f'{site.base_url}/challenge')
		await asyncio.sleep(0.1)
		assert await guard.challenge_present(session) is True
		tools = GuardedTools({}, own_mode=True, person_wait_seconds=10, budget=JobBudget(60))
		res = await tools.wait_for_person(session)
		assert res.error is None
		assert await guard.challenge_present(session) is False
	finally:
		await provider.close()


@integration
@requires_chromium
async def test_challenge_that_never_clears_times_out(site, tmp_path, monkeypatch):
	monkeypatch.setattr(guard, 'bring_to_front', lambda *a, **k: _noop())
	monkeypatch.setattr(guard, 'notify_person', lambda *a, **k: None)
	monkeypatch.setattr(guard, '_PERSON_POLL_SECONDS', 0.1)
	provider, session = await _open(site, tmp_path)
	try:
		await session.navigate_to(f'{site.base_url}/challenge-stuck')
		assert await guard.challenge_present(session) is True
		tools = GuardedTools({}, own_mode=True, person_wait_seconds=0, budget=JobBudget(60))
		res = await tools.wait_for_person(session)
		assert res.error and 'captcha_failed' in res.error
	finally:
		await provider.close()


@integration
@requires_chromium
async def test_badge_only_recaptcha_is_not_a_check(site, tmp_path):
	provider, session = await _open(site, tmp_path)
	try:
		await session.navigate_to(f'{site.base_url}/badge')
		assert await guard.challenge_present(session) is False
	finally:
		await provider.close()


# ───────────── helpers ─────────────

async def _noop():
	return None


async def _true():
	return True


async def _false():
	return False
