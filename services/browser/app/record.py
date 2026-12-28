"""Writes down what a run does to a form, so that a run that provably went through leaves a recipe (recipe.py).

It listens to `GuardedTools.act`: every action of the model, and every step of a replay, comes by here before it happens. The page is
read fresh each time, so what is written down is what was really there. Anything that could not be repeated for somebody else (a click
at a spot, a choice about the person, a page opened by hand) means that no recipe is made; the run itself goes on as ever."""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError

from .form_page import Control, FormSeen, page_forms
from .prompt import normalize
from .recipe import PAGES_MAX, TYPED, Private, Recipe, RecipeControl, RecipePage, RecipePress, RecipeStep, Values, asker_of, choice_ok, key_for, _STATE, option_for, place_of, plain, press_ok, step_ok, success_pattern

log = logging.getLogger('sepia.browser.record')

# After a choice a form may show more fields. Waited for here and in the replay alike, so both see the same page.
SETTLE_SECONDS = 0.4
_COOKIES = re.compile(r'\b(?:cookies?|accept(?: all)?|reject(?: all)?|decline|got it|allow all|necessary only|close|dismiss)\b', re.I)
_IGNORED = {'done', 'wait', 'scroll', 'scroll_to_text', 'find_text', 'screenshot', 'dropdown_options', 'wait_for_person', 'search_page', 'find_elements'}


def cookie_button(label: str) -> bool:
	return len(label) <= 60 and bool(_COOKIES.search(label))


@dataclass
class _Page:
	domain: str
	path: str
	controls: list[RecipeControl]
	words: str | None
	texts: list[str]
	"""What the page said, to be checked for anything of the person. Forgotten with the run."""
	steps: dict[int, RecipeStep] = field(default_factory=dict)
	press: RecipePress | None = None
	ours: set[tuple[str, str, str]] = field(default_factory=set)
	"""Fields that a step on an earlier state of the same form has set."""
	unfair: set[int] = field(default_factory=set)
	"""Fields that say something about the person as the page set them."""

	def touched(self, i: int) -> bool:
		"""Set by a step here, or before. One of a group of choices speaks for all of it."""
		c = self.controls[i]
		return i in self.steps or key_of(c) in self.ours or (c.kind == 'radio' and any(self.controls[n].kind == 'radio' and self.controls[n].name == c.name for n in self.steps))

	def set_here(self) -> set[tuple[str, str, str]]:
		"""What counts as set on the next state of this form. Two fields that look the same cannot be told apart, so neither does."""
		keys = [key_of(c) for c in self.controls]
		return {k for i, k in enumerate(keys) if self.touched(i) and keys.count(k) == 1}


def key_of(c: RecipeControl) -> tuple[str, str, str]:
	return c.kind, c.label, c.name


class Recorder:
	def __init__(self, values: Values, identify: Values, company: list[str]):
		self._values = values
		self._company = company
		self.private = Private(values, identify)
		self._pages: list[_Page] = []
		self.lost: str | None = None
		"""Why this run leaves no recipe, as a fixed word. None: so far it would."""

	def lose(self, why: str) -> None:
		self.lost = self.lost or why

	async def before(self, name: str, params: dict[str, Any], node: Any, session: Any) -> Callable[[], None] | None:
		"""Look at an action that is about to happen. Returns what to write down once it has worked. Never raises."""
		if self.lost or name in _IGNORED:
			return None
		if name == 'send_keys':
			if str(params.get('keys', '')).split('+')[-1].strip().lower() in ('enter', 'space'):
				self.lose('sent_by_key')
			return None
		if name not in ('input', 'select_dropdown', 'click'):
			self.lose('went_elsewhere')
			return None
		try:
			return await self._look(name, params, node, session)
		except Exception:
			log.warning('could not read the page for a recipe')  # no traceback: it can carry the CDP address
			self.lose('unreadable')
			return None

	async def _look(self, name: str, params: dict[str, Any], node: Any, session: Any) -> Callable[[], None] | None:
		if node is None:
			self.lose('unknown_spot')
			return None
		if self._pages and self._pages[-1].press is None:
			await asyncio.sleep(SETTLE_SECONDS)
		seen = await page_forms(session)
		form, control = seen.at(node)
		if control is None:
			self.lose('unknown_spot')
			return None
		url = str(await session.get_current_page_url() or '')
		if form is None:
			return self._press_outside(control, [c for c in seen.loose if c.kind == control.kind and c.raw == control.raw], seen.beside(None, control), url)
		index = form.controls.index(control)
		if name == 'click' and control.kind in ('checkbox', 'radio'):
			return self._tick(form, index, control, url)
		if name == 'click' and control.kind == 'button':
			beside = seen.beside(form, control)
			return lambda: self._pressed(form, control, beside, url)
		if name == 'click':
			# Standing in a field changes nothing. A home-made dropdown does, and cannot be told from outside.
			if control.kind == 'widget':
				self.lose('home_made_field')
			return None
		return self._put(form, index, control, str(params.get('text', '')), url)

	def _put(self, form: FormSeen, index: int, control: Control, text: str, url: str) -> Callable[[], None] | None:
		if not text.strip():
			return None
		keys = [k for k, v in self._values.items() if any(normalize(x) == normalize(text) for x in (v if isinstance(v, list) else [v]))]
		says = control.raw or control.name.replace('_', ' ')
		step: RecipeStep | None = None
		if control.kind in TYPED:
			key = key_for(keys, says)
			step = RecipeStep(field=index, value=key) if key else None
		elif control.kind == 'select':
			by_value = [k for k, v in self._values.items() if isinstance(v, str) and v.strip() and k != 'submitterRole' and (o := option_for(control.options, k, v)) and normalize(o) == normalize(text)]
			key = key_for(by_value, says) if by_value else None
			if key:
				step = RecipeStep(field=index, value=key)
			elif not by_value and choice_ok(text, control.raw):
				step = RecipeStep(field=index, pick=plain(text, self._company))
		if step is None:
			self.lose('not_for_everybody')
			return None
		return self._step(form, step, url)

	def _tick(self, form: FormSeen, index: int, control: Control, url: str) -> Callable[[], None] | None:
		want = True if control.kind == 'radio' else not control.on
		if want and not choice_ok(control.raw, control.question):
			self.lose('not_for_everybody')
			return None
		return self._step(form, RecipeStep(field=index, tick=want), url)

	def _step(self, form: FormSeen, step: RecipeStep, url: str) -> Callable[[], None] | None:
		if not step_ok(step, form.controls[step.field].kept(self._company)):
			self.lose('forbidden_field')
			return None

		def write() -> None:
			page = self._page(form, url)
			# Taken out first, so that what was done last also stands last.
			page.steps.pop(step.field, None)
			if step.tick is True and form.controls[step.field].kind == 'radio':
				name = page.controls[step.field].name
				for i in [i for i in page.steps if page.controls[i].kind == 'radio' and page.controls[i].name == name]:
					del page.steps[i]
			page.steps[step.field] = step

		return write

	def _page(self, form: FormSeen, url: str) -> _Page:
		"""The page the run is on. A new one after a press, and when the form is no longer what it was."""
		controls, words = form.kept(self._company), form.words(self._company)
		domain, path = self._place(url)
		last = self._pages[-1] if self._pages else None
		if last is not None and last.press is None and last.words == words and [c.model_copy(update={'on': False, 'chosen': None}) for c in last.controls] == [c.model_copy(update={'on': False, 'chosen': None}) for c in controls] and last.path == path:
			return last
		page = _Page(domain, path, controls, words, texts=[form.text, *(c.raw for c in form.controls), *(o for c, k in zip(form.controls, controls) if k.options not in (None, 'many') for o in c.options)])
		if last is not None and last.press is None:
			page.ours = last.set_here()
		page.unfair = {i for i, c in enumerate(form.controls) if not c.fair()}
		self._pages.append(page)
		return page

	def _place(self, url: str) -> tuple[str, str]:
		domain, path = place_of(url, self._company)
		return domain, '/'.join('*' if p and (self.private.told_by(p) or self.private.is_state(p)) else p for p in path.split('/'))

	def _pressed(self, form: FormSeen, control: Control, beside: list[str], url: str) -> None:
		label = plain(control.raw, self._company)
		if not label or sum(c.kind == 'button' and plain(c.raw, self._company) == label for c in form.controls) != 1:
			return self.lose('no_words')
		if not press_ok(control.raw, beside):
			return self.lose('not_for_everybody')
		page = self._page(form, url)
		now = form.kept(self._company)
		for i, c in enumerate(form.controls):
			if page.touched(i):
				continue
			# Nobody touched it, and it is sent with the rest: "Nevada resident", chosen by the page.
			if not c.fair():
				return self.lose('not_for_everybody')
			if (now[i].on, now[i].chosen) != (page.controls[i].on, page.controls[i].chosen):
				return self.lose('changed_by_itself')
		fields = {(c.kind, c.label, c.name) for c in page.controls}
		if any(p is not page and p.press is not None and p.press.label == label and p.path == page.path and {(c.kind, c.label, c.name) for c in p.controls} & fields for p in self._pages):
			# It came back with a complaint and was sent again. Doing that on purpose is no recipe.
			return self.lose('sent_twice')
		page.press = RecipePress(kind='button', label=label[:300])

	def _press_outside(self, control: Control, same: list[Control], beside: list[str], url: str) -> Callable[[], None] | None:
		label = plain(control.raw, self._company)
		if len(same) != 1 or not label or len(label) > 300 or control.kind not in ('button', 'link'):
			self.lose('no_words')
			return None
		if not press_ok(control.raw, beside, control.kind == 'button' and not cookie_button(label)):
			self.lose('not_for_everybody')
			return None

		def write() -> None:
			self._pages.append(_Page(*self._place(url), [], None, [control.raw], press=RecipePress(kind=control.kind, label=label, maybe=control.kind == 'button' and cookie_button(label))))  # type: ignore[arg-type]

		return write

	def recipe(self, *, quote: str, after: str, before: str) -> Recipe | None:
		"""The recipe of a run that is proven to have gone through, or None (`lost` says why). `quote`: what confirmed it."""
		if self.lost:
			return None
		if not self._pages or self._pages[-1].press is None or self._pages[-1].press.maybe or not any(s.value for p in self._pages for s in p.steps.values()):
			self.lose('nothing_sent')
			return None
		if len(self._pages) > PAGES_MAX:
			self.lose('too_long')
			return None
		if any(self.private.told_by(t) for p in self._pages for t in p.texts):
			self.lose('tells_the_person')
			return None
		if any(i in p.unfair and not p.touched(i) for p in self._pages if p.press is None for i in range(len(p.controls))):
			self.lose('not_for_everybody')
			return None
		if any(_STATE.search(t) for p in self._pages for t in [p.path, p.press.label if p.press else '', *(t for c in p.controls for t in (c.label, c.name.replace('_', ' ')))]):
			self.lose('names_a_state')
			return None
		success = success_pattern(quote, after, before, self.private, self._company)
		if success is None:
			self.lose('unclear_success')
			return None
		try:
			return Recipe(asker=asker_of(self._values), pages=[RecipePage(domain=p.domain, path=p.path, controls=[c.model_copy(update={'chosen': None}) if p.touched(i) else c for i, c in enumerate(p.controls)], words=p.words, steps=[s for s in p.steps.values() if s.tick is None or s.tick != p.controls[s.field].on], press=p.press) for p in self._pages], success=success)
		except ValidationError:
			self.lose('bad_shape')
			return None
