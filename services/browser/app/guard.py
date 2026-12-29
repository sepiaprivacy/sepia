"""A Browser Use action set with the dangerous actions removed, typing restricted to the allowed values, and every human
check out of reach: the agent cannot click one, type into one, or send a form that has one."""

import asyncio
import logging
import re
import shutil
import subprocess
import time
from collections.abc import Awaitable, Callable
from typing import Any

from . import config as _config  # noqa: F401  (sets Browser Use env vars before import)
from browser_use import ActionResult, Tools
from browser_use.browser import BrowserSession
from pydantic import BaseModel

from .choices import allowed_choices, choice_allowed
from .evidence import page_text
from .prompt import FormReport, allowed_texts, normalize, value_keys
from .seen import SNAPSHOT_JS, ClickedBlock, PageSeen, WantedRecord, another_record, clicked_block, page_seen, surname_of
from .waits import current_person_wait
from .walls import AGREEMENT_REFUSAL, FOCUSED_BOX_JS, FOCUSED_FORM_JS, Field, Wall, address_wall, agreement, agreement_at, button_wall, form_of, form_wall, label_of, sending_agrees, wall_refusal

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

# A CAPTCHA answer box, so a refusal to type there can say what it is. The box is recognised by its own attributes, or by
# sitting inside a CAPTCHA widget. A word such as "verification" on some enclosing section proves nothing: privacy forms
# have "identity verification" sections full of ordinary fields.
_CAPTCHA_HINT = re.compile(r'captcha|challenge|turnstile|human|robot|verif|security.?code|answer', re.I)
_CAPTCHA_WIDGET = re.compile(r'captcha|cf-turnstile|challenges\.cloudflare\.com', re.I)
# A field that says it holds personal data is never an answer box, whatever else its attributes say.
_PERSONAL_HINT = re.compile(r'birth|dob|ssn|social|phone|mobile|addr|street|zip|postal|city|state|country|name|mail|licen[cs]e|passport|account|password|card', re.I)
_PERSONAL_TYPES = {'email', 'tel', 'date', 'password', 'month', 'datetime-local'}
_HINT_ATTRS = ('id', 'name', 'class', 'placeholder', 'aria-label', 'title', 'src', 'for')

# One press per call: a named key, or modifiers plus a key. Anything else Browser Use types as text, character by
# character ("Tab Tab Enter" lands in the field as those words), so it is refused.
_ONCE = (
	'Refused: this form was sent already with these values, and the page has not changed. Never send it twice. Look for a confirmation; '
	'if there is none, stop with outcome failed and say that the page did not confirm it.'
)
_KEY_NAMES = {
	'enter', 'tab', 'escape', 'esc', 'space', 'backspace', 'delete', 'arrowdown', 'arrowup', 'arrowleft', 'arrowright',
	'up', 'down', 'left', 'right', 'pagedown', 'pageup', 'home', 'end',
}
_MODIFIERS = {'control', 'ctrl', 'shift', 'alt', 'meta', 'cmd', 'command'}
# Shift plus a character is just that character in capitals: typing. A shortcut needs one of these.
_SHORTCUT_MODIFIERS = _MODIFIERS - {'shift'}

# Elements a click only fills in or focuses. A click on anything else after the last typed value may be the submit.
_NOT_A_BUTTON = {'select', 'option', 'textarea', 'label'}
_BUTTON_INPUT_TYPES = {'submit', 'button', 'image', 'reset'}

# The box of a human check in the page's own tree: its container, or the frame it is drawn in.
_WIDGET_CLASSES = {'g-recaptcha', 'h-captcha', 'cf-turnstile'}
_WIDGET_FRAME = re.compile(r'//(?:challenges\.cloudflare\.com|[\w.-]*hcaptcha\.com|[\w.-]*recaptcha\.net|(?:www\.)?google\.com/recaptcha|recaptcha\.google\.com|[\w.-]*captcha-delivery\.com)', re.I)

# A human check that waits for a person: a challenge page by title, or a visible challenge widget. A hidden widget, a
# reCAPTCHA badge or button (no challenge shown), and a widget that let the visitor through by itself are NOT checks, so
# this is deliberately stricter than the CAPTCHA sniff used for the final outcome.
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
    'iframe[src*="captcha-delivery.com"]', '#px-captcha', '.h-captcha', '#challenge-form', '#cf-challenge-running', '.challenge-form'];
  const quiet = (el) => el.matches('button, input, [data-size=invisible]') || el.closest('.grecaptcha-badge');
  const through = (el) => {
    const box = el.closest('.g-recaptcha, .h-captcha, .cf-turnstile') || el.closest('form');
    return !!box && [...box.querySelectorAll('[name=g-recaptcha-response], [name=h-captcha-response], [name=cf-turnstile-response]')].some((t) => t.value);
  };
  return [...document.querySelectorAll(sels.join(','))].some((el) => visible(el) && !quiet(el) && !through(el));
})()
"""

# Enter and Space act on whatever has the focus: true when that is a human check, or a form that has one.
_FOCUS_ON_CHECK_JS = r"""
(() => {
  const sel = '.g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*="challenges.cloudflare.com"], iframe[src*="/recaptcha/"], ' +
    'iframe[src*="recaptcha.net"], iframe[src*="hcaptcha.com"], iframe[src*="captcha-delivery.com"], #px-captcha';
  const at = document.activeElement;
  if (!at || at === document.body) return false;
  if (at.closest(sel)) return true;
  const form = at.closest('form');
  return !!form && !!form.querySelector(sel);
})()
"""

_LEFT_TO_A_PERSON = 'A human check is on the page. Leave it alone and do nothing else here: stop now with outcome captcha_failed.'
_CALL_THE_PERSON = 'A human check is on the page. Do not click or type into it; call wait_for_person and let the person pass it.'
# Actions that move a job forward. With a human check in the way none of them runs; reading and scrolling may.
_ACTING = {'click', 'input', 'select_dropdown', 'send_keys', 'navigate', 'go_back'}

# Pages kept per run for checking the record a run says it chose. A form run visits a handful.
_PAGES_MAX = 30

# How often `wait_for_person` looks again while the person works on the check.
_PERSON_POLL_SECONDS = 2.0


async def challenge_present(browser_session: Any) -> bool:
	"""True when the current page shows a human check the person must pass."""
	return await _truthy(browser_session, _CHALLENGE_PRESENT_JS)


async def challenge_cleared(browser_session: Any, seconds: float = 10.0, present: Callable[[Any], Awaitable[bool]] | None = None) -> bool:
	"""Many sites show a short "Just a moment" page that goes away by itself. Wait for that, touching nothing. False
	when a check is still there afterwards: that one wants a person. `present`: another way to tell than `challenge_present`."""
	present = present or challenge_present
	for _ in range(int(seconds * 2)):
		if not await present(browser_session):
			return True
		await asyncio.sleep(0.5)
	return not await present(browser_session)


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
	"""`Enter`, `Tab`, `Shift+Tab`, `Control+a` are presses. `hello`, `a`, `Shift+J`, `0 1 / 0 1` and `Tab Tab Enter` are
	typing (Browser Use sends any string that is not one key or one shortcut as text) and are not."""
	keys = keys.strip()
	if not keys or any(ch.isspace() for ch in keys):
		return False
	if keys.lower() in _KEY_NAMES:
		return True
	if '+' not in keys:
		return False
	*mods, main = [part.strip().lower() for part in keys.split('+')]
	if not mods or not main or any(m not in _MODIFIERS for m in mods):
		return False
	if main in _KEY_NAMES:
		return True
	return len(main) == 1 and any(m in _SHORTCUT_MODIFIERS for m in mods)


UrlGuard = Callable[[str], 'str | None']


class GuardedTools(Tools):
	"""Tools for one job. `values` are the only strings the model may type.

	A human check ends the job (`check_seen`, read by agent.py): one that fills the page, or one in the form that is about
	to be sent, unless it goes away by itself. Nothing on it is clicked or typed into, whatever the model asks for.

	`url_guard` (search jobs) returns a reason when a URL may not be visited: a `navigate` there is refused, and a click
	that lands there is undone by going back to the last allowed page. A search also accepts no terms and no legal statement
	(walls.py `agreement`).

	`own_mode` (BROWSER_PROVIDER=own) adds the `wait_for_person` tool and refuses clicks while a human check is on the
	page: the person at the computer passes the check, never the agent.

	`typed_keys` are the keys of `values` that were really typed. With `watch` (the name of the person whose record is
	looked for), the text and links of each page the run was on are kept in `pages`, and the row or card around each
	click in `clicked` (memory only), so the record a run says it chose can be checked against them.

	With `record` (the approved listing's link and facts), a click inside another person's row or card is refused
	before it happens, and counted in `refused_records`.

	With `form_start` (form jobs: the address the opt-out begins at), nothing is typed, chosen or sent on a page or in a form that
	makes an account, signs in or takes money (walls.py). `wall` says which it was, until something else may be filled in."""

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
		record: WantedRecord | None = None,
		form_start: str | None = None,
	):
		super().__init__(exclude_actions=list(EXCLUDED_ACTIONS), output_model=output_model)
		self._allowed = allowed_texts(values)
		self._choices = allowed_choices(values)
		self._keys = value_keys(values)
		self._values = values
		self._watch = bool(watch)
		self._surname = surname_of(watch) if watch else None
		self._record = record if self._surname else None
		self.refused_records = 0
		self.typed_keys: set[str] = set()
		self.pages: list[PageSeen] = []
		self.clicked: list[ClickedBlock] = []
		# Pages that could not be read or kept. With any, "no page showed the person" can no longer be said.
		self.pages_missed = 0
		self._url_guard = url_guard
		self._form_start = form_start
		# The person's own name and listing are no sign of a payment, whatever they are called (walls.py).
		self._names = tuple(n for n in (watch, values.get('fullName')) if isinstance(n, str) and n.strip())
		self._listing = str(values.get('listingUrl') or '')
		self.wall: Wall | None = None
		self._last_ok_url: str | None = None
		self._own_mode = own_mode
		self._person_wait_seconds = person_wait_seconds
		self._budget = budget
		self.blocked_inputs = 0
		self.blocked_urls = 0
		# Evidence for the outcome, kept by code: which values went into the page, whether a button was pressed after
		# the last of them, and what the page said just before that press.
		self.filled: list[str] = []
		self.submit_pressed = False
		self.pressed_at: int | None = None  # epoch milliseconds
		self.text_before_submit = ''
		self.check_seen = False
		self._sent: list[tuple[str, frozenset[str]]] = []
		# A search: what its pages printed, link by link, to hold the model's report against (app/printed.py).
		self.printed: list[Any] = []
		# A form job: writes down the steps that worked, for the next person (app/record.py).
		self.recorder: Any = None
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
			if name in _ACTING:
				refusal = await self._human_check(name, params, browser_session)
				if refusal:
					self.blocked_inputs += int(self._own_mode)
					return ActionResult(error=refusal)
			if self._url_guard is not None and await self._agrees(name, params, browser_session):
				self.blocked_inputs += 1
				log.warning('refused to accept a legal statement')
				return ActionResult(error=AGREEMENT_REFUSAL)
			if name in _ACTING and self._form_start is not None:
				wall = await self._wall_at(name, params, browser_session)
				if wall:
					self.wall = wall
					log.warning('refused a step of an opt-out that would make an account, sign in or pay')
					return ActionResult(error=wall_refusal(wall))
				if name == 'input':
					self.wall = None
			if name == 'upload_file':  # belt and braces: it is excluded from the schema already
				return ActionResult(error='File uploads are disabled. If the form requires a document, stop and report it as missing.')
			if name == 'input':
				refusal = await self._check_input(params, browser_session)
				if refusal:
					self.blocked_inputs += 1
					log.warning('refused to type a value that is not one of the allowed values')
					return ActionResult(error=refusal)
				self._note_filled(str(params.get('text', '')))
			if name == 'select_dropdown':
				text = str(params.get('text', ''))
				if not choice_allowed(text, self._choices):
					self.blocked_inputs += 1
					log.warning('refused to select a dropdown option that is not one of the allowed values')
					return ActionResult(error=(
						f'Refused to select {text[:40]!r}: a dropdown may only be set to one of the allowed values, or to an option about '
						'the request itself (its type, who is asking). If a required dropdown needs data you were not given, stop and '
						'report what is missing.'
					))
				self._note_filled(text)
			if name == 'send_keys':
				keys = str(params.get('keys', ''))
				if not keys_are_control_keys(keys):
					self.blocked_inputs += 1
					return ActionResult(error='send_keys may only press one key or one shortcut per call (Enter, Tab, Escape, an arrow, Control+a). Use input with an allowed value to type text.')
				if self._url_guard is None and keys.strip().lower() == 'enter':
					if await self._sent_before(browser_session):
						return ActionResult(error=_ONCE)
					await self._note_press(browser_session)
			if name == 'click':
				# The wrong person's record is refused here, before the click, not found out after the form went.
				if self._record is not None:
					block = await self._block_of(params, browser_session)
					if block is not None and another_record(block, self._record):
						self.refused_records += 1
						log.warning('refused a click inside a record that is not the approved listing')
						return ActionResult(error=(
							'Refused: that row or card is another person\'s record, not the listing to remove. Choose only the record '
							'whose link is listingUrl or that fits the facts for recognising it. If no record on the page does, do '
							'not choose and do not submit: stop and report blocked.'
						))
				# Form jobs only: a search submits nothing, so there is no press to keep evidence of.
				if self._url_guard is None and await self._is_button(params.get('index'), browser_session):
					if _sends(await self._clicked_node(params, browser_session)) and await self._sent_before(browser_session):
						return ActionResult(error=_ONCE)
					await self._note_press(browser_session)
			if name == 'navigate' and self._url_guard:
				reason = self._url_guard(str(params.get('url', '')))
				if reason:
					self.blocked_urls += 1
					return ActionResult(error=f'Refused to open that page. {reason}')
		typing = [str(params.get('text', '')) for name, params in action.model_dump(exclude_unset=True).items() if name == 'input' and params]
		# Which record a click is in has to be read before the click changes the page.
		blocks = [await self._block_of(params, browser_session) for name, params in action.model_dump(exclude_unset=True).items() if name == 'click' and params] if self._surname else []
		noted = [await self.recorder.before(name, params, await self._clicked_node(params, browser_session), browser_session) for name, params in action.model_dump(exclude_unset=True).items() if params is not None] if self.recorder else []
		if self._url_guard is None:
			result = await super().act(action, browser_session, *args, **kwargs)
		else:
			if self._last_ok_url is None:
				self._last_ok_url = await _current_url(browser_session)
			result = await self._after(await super().act(action, browser_session, *args, **kwargs), browser_session)
			await self.remember_links(browser_session)
		if not getattr(result, 'error', None):
			for text in typing:
				self.typed_keys.update(self._keys_of(text))
			self.clicked.extend(b for b in blocks if b is not None and b not in self.clicked)
			for write in noted:
				if write is not None:
					write()
		if self._watch:
			await self.remember_page(browser_session)
		return result

	async def _human_check(self, name: str, params: dict[str, Any], browser_session: Any) -> str | None:
		"""Why this action may not run: it would touch a human check, or send a form that has one. None when it may."""
		if self.check_seen:
			return _LEFT_TO_A_PERSON
		node = await self._clicked_node(params, browser_session) if name == 'click' else None
		on_widget = node is not None and _in_widget(node)
		if self._own_mode:
			keys = name == 'send_keys' and _presses(params)
			if on_widget or ((name == 'click' or keys) and await challenge_present(browser_session)):
				return _CALL_THE_PERSON
			return None
		if await self._check_page(browser_session):
			return self._stop_at_check()
		if name == 'click':
			meets = on_widget or node is None or _sends_past_widget(node)
		else:
			meets = name == 'send_keys' and _presses(params) and await _truthy(browser_session, _FOCUS_ON_CHECK_JS)
		if meets and await challenge_present(browser_session) and not await challenge_cleared(browser_session):
			return self._stop_at_check()
		# A widget that asks for nothing right now is still not the agent's to click.
		return _LEFT_TO_A_PERSON if on_widget else None

	async def _agrees(self, name: str, params: dict[str, Any], browser_session: Any) -> bool:
		"""A search: would this accept a legal statement in the person's name?"""
		if name == 'click':
			node = await self._clicked_node(params, browser_session)
			return node is not None and agreement_at(node)
		if name == 'send_keys' and _presses(params):
			box = await _read(browser_session, FOCUSED_BOX_JS)
			if not isinstance(box, dict):
				return False
			# Enter in a field presses the button of its form. Space there is only a space.
			enter = str(params.get('keys', '')).split('+')[-1].strip().lower() == 'enter'
			return agreement(str(box.get('label') or ''), str(box.get('around') or ''), sends=bool(box.get('sends'))) or (enter and any(sending_agrees(f) for f in box.get('forms') or []))
		return False

	async def _wall_at(self, name: str, params: dict[str, Any], browser_session: Any) -> Wall | None:
		"""Would this action make an account, sign in or pay, or is it on a page for that? Going back is always free."""
		start = self._form_start
		assert start is not None
		if name == 'go_back':
			return None
		if name == 'navigate':
			return address_wall(str(params.get('url', '')), start, names=self._names, listing=self._listing)
		if name == 'send_keys' and not _presses(params):
			return None
		here = address_wall(await _current_url(browser_session) or '', start, names=self._names, listing=self._listing)
		if here:
			return here
		login = address_wall(start, 'https://elsewhere.invalid/') == 'account'
		if name == 'send_keys':
			form = await _read(browser_session, FOCUSED_FORM_JS)
			if not isinstance(form, dict):
				return self.wall  # nothing has the focus: what was refused before is still what is there
			return button_wall(str(form.get('own') or ''), login_is_the_way=login, names=self._names) or form_wall([Field(**f) for f in form.get('fields') or []], list(form.get('buttons') or []), login_is_the_way=login, names=self._names)
		node = await self._clicked_node(params, browser_session)
		if node is None:
			return None
		if name == 'click':
			if not _button(node):
				return None  # a box to tick or a field to stand in sends nothing
			own = button_wall(label_of(node), login_is_the_way=login, names=self._names)
			# A link leaves the form alone, so only its words count.
			if own or any(_tag(n) == 'a' for n in _above(node, 5)):
				return own
		return form_wall(*form_of(node), login_is_the_way=login, names=self._names)

	def _stop_at_check(self) -> str:
		self.check_seen = True
		log.warning('a human check is in the way; the job stops here')
		return _LEFT_TO_A_PERSON

	@staticmethod
	async def _check_page(browser_session: Any) -> bool:
		"""The page is nothing but a human check, and it did not go away by itself."""
		from .answer import check_page  # answer.py builds on this module

		return not await challenge_cleared(browser_session, present=check_page)

	@staticmethod
	async def _clicked_node(params: dict[str, Any], browser_session: Any) -> Any:
		"""What a click would land on, or None when that is not known."""
		index, x, y = params.get('index'), params.get('coordinate_x'), params.get('coordinate_y')
		try:
			if isinstance(index, int):
				return await browser_session.get_element_by_index(index)
			if isinstance(x, int) and isinstance(y, int):
				return await browser_session.get_dom_element_at_coordinates(x, y)
		except Exception:
			log.debug('could not look up what a click lands on')
		return None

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
			node = await self._clicked_node(params, browser_session)
			if node is None:
				return None
			return clicked_block(node, self._surname, await _current_url(browser_session) or '')
		except Exception:
			return None

	async def remember_page(self, browser_session: Any) -> None:
		"""Keep what the page shows now. Never raises: a page that cannot be read or kept is counted as missed. Called
		after every action of the agent, and by the job itself for a page code read without an agent (agent.py)."""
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

	def _note_filled(self, text: str) -> None:
		"""One of the customer's values went into the page: remember which, and that a new one was not sent yet."""
		keys = self._keys.get(normalize(text))
		if not keys:
			return
		fresh = [key for key in keys if key not in self.filled]
		self.filled.extend(fresh)
		# Typed once more after a press: the form came back, and what was sent stays sent.
		if fresh:
			self._set_pressed(False)

	async def _sent_before(self, browser_session: Any) -> bool:
		"""The same form with the same values was sent already in this job, and the page shows what it showed then. Whether
		it arrived is for a look at the listing to say, not for a second press. A page that changed (the next step, a
		message about a field) or a value more is another matter."""
		now = (await page_text(browser_session), frozenset(self.filled))
		if self.filled and now in self._sent:
			log.warning('refused to send the same form twice')
			return True
		self._sent.append(now)
		return False

	async def _note_press(self, browser_session: Any) -> None:
		"""A button (or Enter) is about to be pressed. Keep what the page said before, so a confirmation can be told
		from text that was there all along."""
		if not self.submit_pressed:
			self.text_before_submit = await page_text(browser_session)
		self.pressed_at = int(time.time() * 1000)
		self._set_pressed(True)

	def _set_pressed(self, pressed: bool) -> None:
		self.submit_pressed = pressed
		tracker = current_person_wait()
		if tracker is not None:
			tracker.pressed = pressed

	@staticmethod
	async def _is_button(index: Any, browser_session: Any) -> bool:
		"""A click that may send the form: anything but a field, a checkbox, a radio button or a dropdown. A click by
		coordinates cannot be looked up, so it counts."""
		if not isinstance(index, int):
			return True
		try:
			node = await browser_session.get_element_by_index(index)
		except Exception:
			return True
		return node is None or _button(node)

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

	async def remember_links(self, browser_session: Any) -> None:
		"""Keep what the results page prints now. Called after every action of a search, and by the job for the page it opened."""
		from .printed import add_page, printed_page  # printed.py builds on this module

		add_page(self.printed, await printed_page(browser_session))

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
		if await self._in_captcha(params.get('index'), browser_session):
			return _CALL_THE_PERSON if self._own_mode else _LEFT_TO_A_PERSON
		return (
			f'Refused to type {text[:40]!r}: only the allowed values from the task may be typed, exactly as given. '
			'If a required field needs data you were not given, stop and report what is missing.'
		)

	@staticmethod
	async def _in_captcha(index: Any, browser_session: Any) -> bool:
		"""The field is a CAPTCHA answer box: its own attributes say so, or it sits inside a CAPTCHA widget."""
		if not isinstance(index, int):
			return False
		try:
			node = await browser_session.get_element_by_index(index)
		except Exception:
			return False
		if node is None:
			return False
		own = _hints(node)
		if _PERSONAL_HINT.search(own) or str((getattr(node, 'attributes', None) or {}).get('type', '')).lower() in _PERSONAL_TYPES:
			return False
		if _CAPTCHA_HINT.search(own):
			return True
		depth = 0
		node = getattr(node, 'parent_node', None)
		while node is not None and depth < 40:
			if _CAPTCHA_WIDGET.search(_hints(node)):
				return True
			node = getattr(node, 'parent_node', None)
			depth += 1
		return False


def _hints(node: Any) -> str:
	"""The attribute values that say what an element is for."""
	attrs = getattr(node, 'attributes', None) or {}
	return ' '.join(str(v) for k, v in attrs.items() if k in _HINT_ATTRS)


def _tag(node: Any) -> str:
	return str(getattr(node, 'node_name', '') or '').lower()


def _button(node: Any) -> bool:
	tag = _tag(node)
	if tag == 'input':
		return str((getattr(node, 'attributes', None) or {}).get('type', 'text')).lower() in _BUTTON_INPUT_TYPES
	return tag not in _NOT_A_BUTTON


def _sends(node: Any) -> bool:
	"""A press that sends a form: a submit button, or one whose words say so. Unknown (a click by coordinates) is not."""
	if node is None:
		return False
	attrs = getattr(node, 'attributes', None) or {}
	if _tag(node) in ('button', 'input') and str(attrs.get('type') or ('submit' if _tag(node) == 'button' else '')).lower() in ('submit', 'image'):
		return True
	try:
		words = f'{node.get_all_children_text()} {attrs.get("value") or ""} {attrs.get("aria-label") or ""}'
	except Exception:
		return False
	return len(words) < 80 and bool(re.search(r'\b(submit|send|remove|delete|opt.?out|confirm)\b', words, re.I))


def _is_widget(node: Any) -> bool:
	"""The box of a human check. Not a site's own button with an invisible reCAPTCHA bound to it: that one asks nothing."""
	attrs = getattr(node, 'attributes', None) or {}
	if _tag(node) == 'iframe':
		return bool(_WIDGET_FRAME.search(str(attrs.get('src') or '')))
	if attrs.get('id') == 'px-captcha':
		return True
	return bool(_WIDGET_CLASSES & set(str(attrs.get('class') or '').lower().split())) and _tag(node) not in ('button', 'input') and attrs.get('data-size') != 'invisible'


def _above(node: Any, limit: int = 60) -> list[Any]:
	"""The node and what it sits in, up to the top of the page (through frames)."""
	out: list[Any] = []
	while node is not None and len(out) < limit:
		out.append(node)
		node = getattr(node, 'parent_node', None)
	return out


def _in_widget(node: Any) -> bool:
	return any(_is_widget(n) for n in _above(node))


def _sends_past_widget(node: Any) -> bool:
	"""A click here may send the form that a human check on this page belongs to. A plain link, and anything in a form
	without a check of its own, has nothing to do with it (a contact box in the footer). Unclear counts as yes."""
	around = _above(node)
	form = next((n for n in around if _tag(n) == 'form'), None)
	if form is None:
		return not any(_tag(n) == 'a' and (getattr(n, 'attributes', None) or {}).get('href') for n in around)
	if not _button(node):
		return False
	stack, budget = [form], 2000
	while stack and budget > 0:
		budget -= 1
		n = stack.pop()
		if _is_widget(n):
			return True
		stack.extend([*(getattr(n, 'children_nodes', None) or []), *(getattr(n, 'shadow_roots', None) or [])])
	return bool(stack)


def _presses(params: dict[str, Any]) -> bool:
	"""Enter or Space: the keys that press what has the focus."""
	return str(params.get('keys', '')).split('+')[-1].strip().lower() in ('enter', 'space')


async def _read(browser_session: Any, expression: str) -> Any:
	"""What an expression gives on the page, or None when it cannot be read."""
	try:
		cdp = await browser_session.get_or_create_cdp_session()
		res = await cdp.cdp_client.send.Runtime.evaluate(params={'expression': expression, 'returnByValue': True}, session_id=cdp.session_id)
		return res.get('result', {}).get('value')
	except Exception:
		log.warning('could not read the form that has the focus')  # no traceback: it can carry the CDP address
		return None


async def _truthy(browser_session: Any, expression: str) -> bool:
	try:
		cdp = await browser_session.get_or_create_cdp_session()
		res = await cdp.cdp_client.send.Runtime.evaluate(params={'expression': expression, 'returnByValue': True}, session_id=cdp.session_id)
		return bool(res.get('result', {}).get('value'))
	except Exception:
		log.warning('could not check for a human check on the page', exc_info=True)
		return False


async def _current_url(browser_session: Any) -> str | None:
	try:
		return await browser_session.get_current_page_url()
	except Exception:
		return None
