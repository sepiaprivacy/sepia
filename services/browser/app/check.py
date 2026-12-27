"""POST /check: does a people-search site's own search page open, and can code read the search form on it?

Plain code, no model. One page is opened and looked at. Nothing is typed, clicked or submitted, and no human check is
touched: a check that goes away by itself is waited for, any other is the answer. The request (`CheckRequest`) has no
field that could carry somebody's details."""

from __future__ import annotations

import asyncio
import base64
import logging
import re
import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .config import Settings, redact
from browser_use import BrowserSession

from .agent import _block_file_chooser, _close_provider
from .domains import on_domains, resolves_privately, search_allowed_domains
from .guard import challenge_cleared
from .models import CheckReason, CheckRequest, CheckResult, CheckVerdict
from .prefill import _wait_for_form, evaluate
from .providers import make_provider
from .search import forbidden_for_search

log = logging.getLogger('sepia.browser.check')

# The page as it stands: how the site answered, its visible words, and whether a human check is drawn on it.
_LOOK_JS = r"""
(() => {
  const drawn = (el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width >= 100 && r.height >= 50 && s.visibility !== 'hidden' && s.display !== 'none' && !el.closest('.grecaptcha-badge');
  };
  const widgets = 'iframe[src*="challenges.cloudflare.com"], iframe[src*="/recaptcha/"], iframe[src*="recaptcha.net"], ' +
    'iframe[src*="hcaptcha.com"], iframe[src*="captcha-delivery.com"], .cf-turnstile, .g-recaptcha, .h-captcha, ' +
    '#challenge-form, #cf-challenge-running, .challenge-form, #px-captcha';
  const nav = performance.getEntriesByType('navigation')[0];
  return {
    url: location.href, title: document.title || '', status: (nav && nav.responseStatus) || 0,
    text: (document.body ? document.body.innerText : '').slice(0, 5000),
    widget: [...document.querySelectorAll(widgets)].some(drawn),
  };
})()
"""

# A human check or a refusal is a page of its own with little else on it. Longer pages only happen to have the words.
_SHORT_PAGE = 1500
_CHECK_TITLE = re.compile(r'just a moment|attention required|checking your browser|verify you are human|are you a robot|security check|one more step', re.I)
_CHECK_TEXT = re.compile(
	r"(?:verify(?:ing)?|confirm|prove) (?:that )?you(?:'re| are) (?:a |not a )?(?:human|robot|bot)\b|performing (?:a )?security verification"
	r'|checking if (?:the|your) site connection is secure|review the security of your connection|checking your browser'
	r'|complete the (?:security check|captcha)|press (?:and|&) hold|are you a (?:human|robot)\b',
	re.I,
)
_REFUSED = re.compile(
	r'access (?:is |has been |to this (?:page|site|website) (?:is|has been) )?(?:denied|restricted|blocked)|you have been (?:temporarily )?blocked'
	r'|(?:been|being|are) rate.?limited|rate limit exceeded|too many requests|403 forbidden|unusual (?:traffic|activity)'
	r'|your ip (?:address )?(?:has been|is|was) (?:blocked|banned)|not available in your (?:country|region|location)|request (?:was |has been )?blocked',
	re.I,
)
_REFUSED_STATUS = (401, 403, 429, 451)

_OPEN_SECONDS = 45
# Our own side cannot reach anything: says nothing about the site.
_OUR_NETWORK = re.compile(r'ERR_(?:INTERNET_DISCONNECTED|NETWORK_CHANGED|PROXY|TUNNEL|INSUFFICIENT_RESOURCES|OUT_OF_MEMORY)')


@dataclass(frozen=True)
class Look:
	url: str = ''
	title: str = ''
	status: int = 0
	text: str = ''
	widget: bool = False


def judge(look: Look, form: bool, domains: list[str]) -> tuple[CheckVerdict, CheckReason | None]:
	"""What the page is. A form that can be read wins: a widget beside it does not stop anybody from reading it."""
	if not look.url.startswith(('http://', 'https://')):
		return 'unreadable', 'not_reached'
	if not on_domains(look.url, domains):
		return 'unreadable', 'moved'
	if form and look.status < 400 and not forbidden_for_search(look.url):
		return 'works', None
	text = look.text.replace('’', "'")
	if len(text) < _SHORT_PAGE:
		if _CHECK_TEXT.search(text):
			return 'human_check', 'check_page'
		# Before the title: Cloudflare gives a flat refusal the same title as its check.
		if _REFUSED.search(text) or _REFUSED.search(look.title):
			return 'turned_away', 'refused'
		if look.widget or _CHECK_TITLE.search(look.title):
			return 'human_check', 'check_page'
	if look.status in _REFUSED_STATUS:
		return 'turned_away', 'refused'
	if look.status >= 500:
		return 'unreadable', 'server_error'
	if look.status >= 400:
		return 'unreadable', 'page_gone'
	return 'unreadable', 'no_form'


async def _look(session: BrowserSession) -> Look:
	seen = await evaluate(session, _LOOK_JS)
	return Look(**seen) if isinstance(seen, dict) else Look()


async def _form_readable(session: BrowserSession, domains: list[str]) -> bool:
	"""The same reading a real search starts with (prefill.py). It looks for the fields and leaves them empty."""
	found: Any = await _wait_for_form(session)
	action = str(found.get('action') or '') if isinstance(found, dict) else ''
	return on_domains(action, domains) and not forbidden_for_search(action)


async def run_check(req: CheckRequest, settings: Settings) -> CheckResult:
	"""Open the page once and say what it is. Never raises."""
	started = time.monotonic()

	def result(verdict: CheckVerdict, reason: CheckReason | None, *, status: int = 0, shot: str | None = None) -> CheckResult:
		return CheckResult(result=verdict, reason=reason, status=status or None, screenshot=shot, seconds=round(time.monotonic() - started, 1))

	if not on_domains(req.url, req.domains) or forbidden_for_search(req.url):
		return result('our_error', 'bad_address')
	if settings.block_private and await asyncio.to_thread(resolves_privately, req.url):
		return result('our_error', 'bad_address')

	workdir = Path(tempfile.mkdtemp(prefix='sepia-check-'))
	# Only the browser a search starts with: a site that turns that one away is not tried with another.
	provider = make_provider(settings, req.cloudCredentials)
	opened = False
	try:
		async with asyncio.timeout(req.timeoutSeconds):
			session = await provider.open(workdir, search_allowed_domains(req.domains), req.timeoutSeconds)
			await asyncio.wait_for(session.start(), timeout=60)
			await _block_file_chooser(session)
			opened = True
			failure = ''
			try:
				await asyncio.wait_for(session.navigate_to(req.url), timeout=_OPEN_SECONDS)
			except Exception as e:
				# A page that is still loading something can be open all the same: look at what is there.
				failure = f'{type(e).__name__}: {e}'
			look = await _look(session)
			if _OUR_NETWORK.search(failure) or _OUR_NETWORK.search(look.text):
				return result('our_error', 'network')
			form = False
			if on_domains(look.url, req.domains):
				await challenge_cleared(session)
				form = await _form_readable(session, req.domains)
				look = await _look(session)
			verdict, reason = judge(look, form, req.domains)
			shot = await _picture(session) if reason not in ('not_reached', 'moved') else None
			return result(verdict, reason, status=look.status, shot=shot)
	except TimeoutError:
		return result('unreadable', 'timeout') if opened else result('our_error', 'browser_error')
	except Exception as e:
		log.error('site check failed: %s', redact(f'{type(e).__name__}: {e}', settings)[:200])
		return result('our_error', 'browser_error')
	finally:
		await _close_provider(provider)
		shutil.rmtree(workdir, ignore_errors=True)


async def _picture(session: BrowserSession) -> str | None:
	try:
		png = await asyncio.wait_for(session.take_screenshot(format='png'), timeout=15)
		return base64.b64encode(png).decode('ascii')
	except Exception:
		log.warning('could not take the picture of a site check', exc_info=True)
		return None


__all__ = ['Look', 'judge', 'run_check']
