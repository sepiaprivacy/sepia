"""A Browser Use action set with the dangerous actions removed and typing restricted to the allowed values."""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from typing import Any

from . import config as _config  # noqa: F401  (sets Browser Use env vars before import)
from browser_use import ActionResult, Tools
from pydantic import BaseModel

from .prompt import FormReport, allowed_texts, normalize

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
	that lands there is undone by going back to the last allowed page."""

	def __init__(self, values: dict[str, str | list[str]], *, output_model: type[BaseModel] = FormReport, url_guard: UrlGuard | None = None):
		super().__init__(exclude_actions=list(EXCLUDED_ACTIONS), output_model=output_model)
		self._allowed = allowed_texts(values)
		self._url_guard = url_guard
		self._last_ok_url: str | None = None
		self.blocked_inputs = 0
		self.blocked_urls = 0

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
			if name == 'navigate' and self._url_guard:
				reason = self._url_guard(str(params.get('url', '')))
				if reason:
					self.blocked_urls += 1
					return ActionResult(error=f'Refused to open that page. {reason}')
		if self._url_guard is None:
			return await super().act(action, browser_session, *args, **kwargs)
		if self._last_ok_url is None:
			self._last_ok_url = await _current_url(browser_session)
		result = await super().act(action, browser_session, *args, **kwargs)
		return await self._after(result, browser_session)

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
