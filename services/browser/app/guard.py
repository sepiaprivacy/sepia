"""A Browser Use action set with the dangerous actions removed and typing restricted to the allowed values."""

import asyncio
import logging
import re
import shutil
import subprocess
import time
from collections.abc import Callable
from typing import Any

from . import config as _config  # noqa: F401  (sets Browser Use env vars before import)
from browser_use import ActionResult, Tools
from browser_use.browser import BrowserSession
from pydantic import BaseModel

from .prompt import FormReport, allowed_texts, normalize
from .seen import SNAPSHOT_JS, ClickedBlock, PageSeen, clicked_block, page_seen, surname_of
from .waits import current_person_wait

log = logging.getLogger('sepia.browser.guard')

# Not available to the model at all.
EXCLUDED_ACTIONS = [
	'upload_file',  # never upload anything (identity documents above all)
	'search',  # no search engines: stay on the broker's site
	'evaluate',  # no arbitrary JavaScript from the model
	'extract',  # costs another model call; the agent has the DOM and the screenshot already
	'save_as_pdf',
	'write_file',
	'replace_file',
	'read_file',
]

# Typing that is not one of the customer's values is allowed only into a CAPTCHA answer box, and only short.
_CAPTCHA_HINT = re.compile(r'captcha|challenge|turnstile|human|robot|verif|security.?code|answer', re.I)
_CAPTCHA_MAX_LEN = 24

_KEY_NAMES = {
	'enter', 'tab', 'escape', 'esc', 'space', 'backspace', 'delete', 'arrowdown', 'arrowup', 'arrowleft', 'arrowright',
	'pagedown', 'pageup', 'home', 'end', 'control', 'ctrl', 'shift', 'alt', 'meta', 'cmd', 'command',
}

# A human check we must hand to the person: a challenge page by title, or a visible challenge widget. A hidden widget or
# a reCAPTCHA badge (v3, no challenge shown) is NOT a check, so this is deliberately stricter than the CAPTCHA sniff
# used for the final outcome.
_CHALLENGE_PRESENT_JS = r"""
(() => {
  const title = (document.title || '').toLowerCase();
  const titleHit = ['just a moment', 'attention required', 'checking your browser', 'verify you are human',
    'are you a robot', 'security check', 'one more step'].some((t) => title.includes(t));
  if (titleHit) return true;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity || '1') > 0.05;
  };
  const sels = ['iframe[src*="challenges.cloudflare.com"]', 'iframe[src*="/recaptcha/"]',
    'iframe[src*="recaptcha.net"]', 'iframe[src*="hcaptcha.com"]', '.cf-turnstile', '.g-recaptcha',
    '.h-captcha', '#challenge-form', '#cf-challenge-running', '.challenge-form'];
  return [...document.querySelectorAll(sels.join(','))].some(visible);
})()
"""

# Pages kept per run for checking the record a run says it chose. A form run visits a handful.
_PAGES_MAX = 30

# How often `wait_for_person` looks again while the person works on the check.
_PERSON_POLL_SECONDS = 2.0


async def challenge_present(browser_session: Any) -> bool:
	"""True when the current page shows a human check the person must pass."""
	try:
		cdp = await browser_session.get_or_create_cdp_session()
		res = await cdp.cdp_client.send.Runtime.evaluate(
			params={'expression': _CHALLENGE_PRESENT_JS, 'returnByValue': True}, session_id=cdp.session_id
		)
		return bool(res.get('result', {}).get('value'))
	except Exception:
		log.warning('could not check for a human check on the page', exc_info=True)
		return False


async def challenge_cleared(browser_session: Any, seconds: float = 10.0) -> bool:
	"""Many sites show a short "Just a moment" page that goes away by itself. Wait for that, touching nothing. False
	when a check is still there afterwards: that one wants a person."""
	for _ in range(int(seconds * 2)):
		if not await challenge_present(browser_session):
			return True
		await asyncio.sleep(0.5)
	return not await challenge_present(browser_session)


async def bring_to_front(browser_session: Any) -> None:
	"""Raise the visible window so the person notices the check. Best effort."""
	try:
		cdp = await browser_session.get_or_create_cdp_session()
		await cdp.cdp_client.send.Page.bringToFront(session_id=cdp.session_id)
	except Exception:
		log.warning('could not bring the browser window to the front', exc_info=True)


def notify_person(title: str = 'Sepia needs you', message: str = 'A site is showing a human check. Please finish it in the Sepia browser window.') -> None:
	"""Desktop notification, best effort, no new dependency. Silently skipped when no helper is installed."""
	try:
		if shutil.which('osascript'):
			script = f'display notification {_applescript(message)} with title {_applescript(title)}'
			subprocess.run(['osascript', '-e', script], check=False, timeout=5, capture_output=True)
		elif shutil.which('notify-send'):
			subprocess.run(['notify-send', title, message], check=False, timeout=5, capture_output=True)
	except Exception:
		log.warning('could not send a desktop notification', exc_info=True)


def _applescript(text: str) -> str:
	return '"' + text.replace('\\', '\\\\').replace('"', '\\"') + '"'


class JobBudget:
	"""The job's own time budget. Time the person spends passing a check is exempt (`start_wait`/`finish_wait`)."""

	def __init__(self, seconds: float):
		self._limit = max(0.0, float(seconds))
		self._started = time.monotonic()
		self._waited = 0.0
		self.person_waiting = False

	def start_wait(self) -> None:
		self.person_waiting = True

	def finish_wait(self, seconds: float) -> None:
		self.person_waiting = False
		self._waited += max(0.0, float(seconds))

	def remaining(self) -> float:
		return self._limit - ((time.monotonic() - self._started) - self._waited)


def keys_are_control_keys(keys: str) -> bool:
	"""`Enter`, `Tab Tab Enter`, `Control+a` are fine; `hello world` is typing and is not."""
	tokens = [t for t in re.split(r'[\s+]+', keys.strip()) if t]
	if not tokens:
		return False
	has_named = False
	for token in tokens:
		if token.lower() in _KEY_NAMES:
			has_named = True
		elif len(token) == 1:
			continue
		else:
			return False
	# A lone single character ("a") would be typing; it must come with a named key ("Control+a").
	return has_named


UrlGuard = Callable[[str], 'str | None']


class GuardedTools(Tools):
	"""Tools for one job. `values` are the only strings the model may type (outside a CAPTCHA answer box).

	`url_guard` (search jobs) returns a reason when a URL may not be visited: a `navigate` there is refused, and a click
	that lands there is undone by going back to the last allowed page.

	`own_mode` (BROWSER_PROVIDER=own) adds the `wait_for_person` tool and refuses clicks while a human check is on the
	page: the person at the computer passes the check, never the agent.

	`typed_keys` are the keys of `values` that were really typed. With `watch` (the name of the person whose record is
	looked for), the text and links of each page the run was on are kept in `pages`, and the row or card around each
	click in `clicked` (memory only), so the record a run says it chose can be checked against them."""

	def __init__(
		self,
		values: dict[str, str | list[str]],
		*,
		output_model: type[BaseModel] = FormReport,
		url_guard: UrlGuard | None = None,
		own_mode: bool = False,
		person_wait_seconds: int = 180,
		budget: JobBudget | None = None,
		watch: str | None = None,
	):
		super().__init__(exclude_actions=list(EXCLUDED_ACTIONS), output_model=output_model)
		self._allowed = allowed_texts(values)
		self._values = values
		self._watch = bool(watch)
		self._surname = surname_of(watch) if watch else None
		self.typed_keys: set[str] = set()
		self.pages: list[PageSeen] = []
		self.clicked: list[ClickedBlock] = []
		# Pages that could not be read or kept. With any, "no page showed the person" can no longer be said.
		self.pages_missed = 0
		self._url_guard = url_guard
		self._last_ok_url: str | None = None
		self._own_mode = own_mode
		self._person_wait_seconds = person_wait_seconds
		self._budget = budget
		self.blocked_inputs = 0
		self.blocked_urls = 0
		if own_mode:
			self.registry.action(
				'Wait while the person at the computer passes a human check (CAPTCHA) in the visible window. Call this as soon '
				'as a check appears; never click or type into the check yourself. Returns when the check is gone, or an error '
				'when the person did not finish in time.'
			)(self.wait_for_person)

	def set_budget(self, budget: JobBudget) -> None:
		"""Give the tools the job's budget, once the browser has started and the agent is about to run."""
		self._budget = budget

	async def act(self, action: Any, browser_session: Any, *args: Any, **kwargs: Any) -> ActionResult:
		for name, params in action.model_dump(exclude_unset=True).items():
			if params is None:
				continue
			if name == 'upload_file':  # belt and braces: it is excluded from the schema already
				return ActionResult(error='File uploads are disabled. If the form requires a document, stop with outcome needs_id.')
			if name == 'input':
				refusal = await self._check_input(params, browser_session)
				if refusal:
					self.blocked_inputs += 1
					log.warning('refused to type a value that is not one of the allowed values')
					return ActionResult(error=refusal)
			if name == 'send_keys' and not keys_are_control_keys(str(params.get('keys', ''))):
				self.blocked_inputs += 1
				return ActionResult(error='send_keys may only press control keys (Enter, Tab, Escape, arrows, shortcuts). Use input with an allowed value to type text.')
			if name == 'click' and self._own_mode and await challenge_present(browser_session):
				self.blocked_inputs += 1
				return ActionResult(error='A human check is on the page. Do not click or type into it; call wait_for_person and let the person pass it.')
			if name == 'navigate' and self._url_guard:
				reason = self._url_guard(str(params.get('url', '')))
				if reason:
					self.blocked_urls += 1
					return ActionResult(error=f'Refused to open that page. {reason}')
		typing = [str(params.get('text', '')) for name, params in action.model_dump(exclude_unset=True).items() if name == 'input' and params]
		# Which record a click is in has to be read before the click changes the page.
		blocks = [await self._block_of(params, browser_session) for name, params in action.model_dump(exclude_unset=True).items() if name == 'click' and params] if self._surname else []
		if self._url_guard is None:
			result = await super().act(action, browser_session, *args, **kwargs)
		else:
			if self._last_ok_url is None:
				self._last_ok_url = await _current_url(browser_session)
			result = await self._after(await super().act(action, browser_session, *args, **kwargs), browser_session)
		if not getattr(result, 'error', None):
			for text in typing:
				self.typed_keys.update(self._keys_of(text))
			self.clicked.extend(b for b in blocks if b is not None and b not in self.clicked)
		if self._watch:
			await self._remember_page(browser_session)
		return result

	def _keys_of(self, text: str) -> list[str]:
		"""The keys of `values` whose value this text is."""
		want = normalize(text)
		if not want:
			return []
		return [k for k, v in self._values.items() if any(normalize(x) == want for x in (v if isinstance(v, list) else [v]))]

	async def _block_of(self, params: dict[str, Any], browser_session: Any) -> ClickedBlock | None:
		"""The row or card a click is in, when it shows the surname looked for. Best effort; never raises."""
		assert self._surname is not None
		try:
			index, x, y = params.get('index'), params.get('coordinate_x'), params.get('coordinate_y')
			if isinstance(index, int):
				node = await browser_session.get_element_by_index(index)
			elif isinstance(x, int) and isinstance(y, int):
				node = await browser_session.get_dom_element_at_coordinates(x, y)
			else:
				return None
			return clicked_block(node, self._surname, await _current_url(browser_session) or '')
		except Exception:
			return None

	async def _remember_page(self, browser_session: Any) -> None:
		"""Keep what the page shows now. Never raises: a page that cannot be read or kept is counted as missed."""
		page: PageSeen | None = None
		try:
			cdp = await browser_session.get_or_create_cdp_session()
			res = await asyncio.wait_for(
				cdp.cdp_client.send.Runtime.evaluate(params={'expression': SNAPSHOT_JS, 'returnByValue': True}, session_id=cdp.session_id),
				timeout=5,
			)
			page = page_seen(res.get('result', {}).get('value'))
		except Exception:
			log.warning('could not read the page a form run is on')  # no traceback: it can carry the CDP address
		if page is None:
			self.pages_missed += 1
		elif page not in self.pages:
			if len(self.pages) < _PAGES_MAX:
				self.pages.append(page)
			else:
				self.pages_missed += 1

	async def wait_for_person(self, browser_session: BrowserSession) -> ActionResult:
		"""Bring the window forward, notify, then poll until the check is gone or the wait runs out."""
		await bring_to_front(browser_session)
		await asyncio.to_thread(notify_person)
		wait_started = time.monotonic()
		tracker = current_person_wait()
		if self._budget is not None:
			self._budget.start_wait()
		if tracker is not None:
			tracker.start()
		try:
			deadline = time.monotonic() + self._person_wait_seconds
			while True:
				if not await challenge_present(browser_session):
					return ActionResult(extracted_content='The human check is gone; continue with the task.', long_term_memory='The person passed the human check.')
				if time.monotonic() >= deadline:
					return ActionResult(error='The human check is still on the page. Stop with outcome captcha_failed.')
				await asyncio.sleep(_PERSON_POLL_SECONDS)
		finally:
			if self._budget is not None:
				self._budget.finish_wait(time.monotonic() - wait_started)
			if tracker is not None:
				tracker.finish()

	async def _after(self, result: ActionResult, browser_session: Any) -> ActionResult:
		"""A click (or a script on the page) took us somewhere a search must not be: go back and say so."""
		assert self._url_guard is not None
		url = await _current_url(browser_session)
		if url is None:
			return result
		reason = self._url_guard(url)
		if not reason:
			self._last_ok_url = url
			return result
		self.blocked_urls += 1
		log.warning('search landed on a forbidden page; going back')
		if self._last_ok_url:
			try:
				await browser_session.navigate_to(self._last_ok_url)
			except Exception:
				log.warning('could not go back after a forbidden page', exc_info=True)
		return ActionResult(error=f'That led to a page a search must not use, so the browser went back. {reason}')

	async def _check_input(self, params: dict[str, Any], browser_session: Any) -> str | None:
		text = str(params.get('text', ''))
		if text == '' or normalize(text) in self._allowed:
			return None
		if len(text) <= _CAPTCHA_MAX_LEN and await self._in_captcha(params.get('index'), browser_session):
			if self._own_mode:
				return 'A human check is on the page. Do not type into it; call wait_for_person and let the person pass it.'
			return None
		return (
			f'Refused to type {text[:40]!r}: only the allowed values from the task may be typed, exactly as given. '
			'If a required field needs data you were not given, stop with outcome needs_id or blocked.'
		)

	@staticmethod
	async def _in_captcha(index: Any, browser_session: Any) -> bool:
		if not isinstance(index, int):
			return False
		try:
			node = await browser_session.get_element_by_index(index)
		except Exception:
			return False
		depth = 0
		while node is not None and depth < 40:
			attrs = getattr(node, 'attributes', None) or {}
			blob = ' '.join(f'{k}={v}' for k, v in attrs.items() if k in ('id', 'name', 'class', 'placeholder', 'aria-label', 'title', 'src', 'for'))
			if _CAPTCHA_HINT.search(blob):
				return True
			node = getattr(node, 'parent_node', None)
			depth += 1
		return False


async def _current_url(browser_session: Any) -> str | None:
	try:
		return await browser_session.get_current_page_url()
	except Exception:
		return None
