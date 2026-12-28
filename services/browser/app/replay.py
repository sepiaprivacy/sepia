"""Takes the steps of a known form again without a model (recipe.py).

Every step goes through `GuardedTools.act`, the same gate the model's own actions pass: only the job's values are typed, a human check
ends the job, another person's record is not clicked, one form is sent once. Before each step the page is read afresh and has to be
exactly the page the recipe knows. At the first thing that is not, the replay stops before it touches it, and the caller lets the
model go on from there. It never presses a button on a form it does not know completely."""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from typing import Any

from .evidence import page_text
from .form_page import Control, FormSeen, PageForms, page_forms
from .guard import GuardedTools
from .prompt import FormReport
from .recipe import KnownRecipe, Recipe, RecipePage, RecipeRun, RecipeStep, Values, asker_of, choice_ok, option_for, plain, press_ok, same_place, step_ok, success_line
from .record import SETTLE_SECONDS, key_of

log = logging.getLogger('sepia.browser.replay')

FIRST_PAGE_SECONDS = 8.0
NEXT_PAGE_SECONDS = 12.0
_MAYBE_SECONDS = 1.5
_LOOK_EVERY = 0.4

HANDED_OVER = """
Code has already done the first steps of this form from what it knew about it, and the page is no longer what it knew. Continue from the
page as it is now. Some fields may be filled in already: check them against the allowed values and complete the rest. Do not open the
form's address again and do not start over: what was sent before must not be sent twice. If the page shows a confirmation, finish with it."""


@dataclass
class Replayed:
	runs: list[RecipeRun] = field(default_factory=list)
	report: FormReport | None = None
	"""Set when every step was taken and the page said what it says after a request that went through."""
	started: bool = False
	"""Something on the page was touched, so whoever goes on has to be told."""


class _Stop(Exception):
	def __init__(self, why: str):
		super().__init__(why)
		self.why = why


def _same(a: Control, b: Control) -> bool:
	return a.node.backend_node_id == b.node.backend_node_id and str(a.node.session_id) == str(b.node.session_id)


def _value(values: Values, key: str) -> str | None:
	v = values.get(key)
	v = next((x for x in v if x.strip()), None) if isinstance(v, list) else v
	return v if v and v.strip() else None


def for_this_person(recipe: Recipe, values: Values) -> bool:
	"""The same one is asking, and there is a value for each required field it fills."""
	return recipe.asker == asker_of(values) and all(_value(values, s.value) is not None for p in recipe.pages for s in p.steps if s.value and p.controls[s.field].required)


@dataclass
class _Here:
	seen: PageForms
	url: str


class Replay:
	def __init__(self, session: Any, tools: GuardedTools, values: Values, company: list[str]):
		self._session = session
		self._tools = tools
		self._values = values
		self._company = company
		self._marks = 0
		self.touched = False
		self._ours: set[tuple[str, str, str]] = set()
		"""Fields of the form that is open that this replay has set."""

	async def _look(self) -> _Here | None:
		"""The page now, or None while it is being replaced."""
		try:
			url = str(await self._session.get_current_page_url() or '')
			seen = await page_forms(self._session)
			return _Here(seen, url) if url == str(await self._session.get_current_page_url() or '') else None
		except Exception:
			log.debug('the page could not be read just now')
			return None

	def _form(self, page: RecipePage, here: _Here, entering: bool) -> FormSeen | None:
		"""The one form that is exactly what the recipe knows. `entering`: also with the same boxes ticked."""
		if not same_place(page.domain, page.path, here.url, self._company):
			return None
		found = []
		for form in here.seen.forms:
			kept = form.kept(self._company)
			same = len(kept) == len(page.controls) and all(a.model_copy(update={**({} if entering else {'on': b.on, 'chosen': b.chosen}), **({'chosen': None} if b.chosen is None else {})}) == b for a, b in zip(kept, page.controls))
			if same and form.words(self._company) == page.words:
				found.append(form)
		return found[0] if len(found) == 1 else None

	def _button(self, page: RecipePage, here: _Here) -> Control | None:
		"""The one button or link outside any form with the words the recipe knows."""
		if page.press is None or not same_place(page.domain, page.path, here.url, self._company):
			return None
		found = [c for c in here.seen.loose if c.kind == page.press.kind and plain(c.raw, self._company) == page.press.label]
		return found[0] if len(found) == 1 else None

	def _known(self, page: RecipePage, here: _Here) -> bool:
		return (self._button(page, here) if page.words is None else self._form(page, here, True)) is not None

	async def find(self, wanted: list[tuple[Recipe, int]], seconds: float) -> tuple[int, int] | None:
		"""Wait until the page is the next one of some recipe. Returns which recipe and which of its pages. A cookie notice that does
		not come up is passed over."""
		started = time.monotonic()
		shown = False
		while True:
			here = await self._look()
			if here is not None:
				for n, (recipe, at) in enumerate(wanted):
					while at < len(recipe.pages):
						page = recipe.pages[at]
						if self._known(page, here):
							return n, at
						if page.press is None or not page.press.maybe or time.monotonic() - started < _MAYBE_SECONDS:
							break
						at += 1
				if not shown and here.seen.closed_frames:
					shown = await self._show(here.seen.closed_frames)
			if time.monotonic() - started >= seconds:
				return None
			await asyncio.sleep(_LOOK_EVERY)

	async def _show(self, frames: list[Any]) -> bool:
		"""Scroll to the frames of a provider far down the page: they can only be read on screen."""
		try:
			cdp = await self._session.get_or_create_cdp_session()
			for frame in frames[:3]:
				await cdp.cdp_client.send.DOM.scrollIntoViewIfNeeded(params={'backendNodeId': frame.backend_node_id}, session_id=cdp.session_id)
		except Exception:
			log.debug('could not scroll to a frame')
		return True

	async def _act(self, name: str, node: Any, **params: Any) -> None:
		"""One action through the guard. The element gets a number of its own, as those the model is shown have."""
		self._marks += 1
		index = 90_000_000 + self._marks
		self._session.update_cached_selector_map({**(self._session._cached_selector_map or {}), index: node})
		self.touched = True
		result = await getattr(self._tools, name)(index=index, browser_session=self._session, **params)
		if getattr(result, 'error', None) or 'not available' in str(getattr(result, 'extracted_content', None) or ''):
			raise _Stop('step_refused')

	async def _still(self, page: RecipePage, entering: bool = False) -> FormSeen:
		"""The form once more, right before something is done to it."""
		until = time.monotonic() + 2.0
		while True:
			here = await self._look()
			form = self._form(page, here, entering) if here else None
			if form is not None:
				return form
			if time.monotonic() >= until:
				raise _Stop('form_changed')
			await asyncio.sleep(_LOOK_EVERY)

	async def _take(self, page: RecipePage, step: RecipeStep, entering: bool) -> None:
		form = await self._still(page, entering)
		control = form.controls[step.field]
		if not step_ok(step, page.controls[step.field]):
			raise _Stop('step_refused')
		if step.value is not None:
			value = _value(self._values, step.value)
			if value is None:
				return  # a field that may stay empty
			if control.kind == 'select':
				option = option_for(control.options, step.value, value)
				if option is None:
					raise _Stop('form_changed')
				await self._act('select_dropdown', control.node, text=option)
			else:
				await self._act('input', control.node, text=value)
				return
		elif step.pick is not None:
			options = [o for o in control.options if plain(o, self._company) == step.pick]
			if len(options) != 1 or not choice_ok(options[0], control.raw):
				raise _Stop('step_refused')
			await self._act('select_dropdown', control.node, text=options[0])
		else:
			if step.tick and not choice_ok(control.raw, control.question):
				raise _Stop('step_refused')
			if control.on != step.tick:
				await self._act('click', control.click)
		await asyncio.sleep(SETTLE_SECONDS)

	async def page(self, page: RecipePage) -> None:
		"""Everything the recipe does on one page. Raises `_Stop` before the first thing that is not as it was."""
		if page.words is None:
			here = await self._look()
			button = self._button(page, here) if here else None
			if button is None:
				raise _Stop('form_changed')
			if not press_ok(button.raw, here.seen.beside(None, button), button.kind == 'button' and not page.press.maybe):  # type: ignore[union-attr]
				raise _Stop('step_refused')
			self._ours = set()
			return await self._act('click', button.node)
		for n, step in enumerate(page.steps):
			await self._take(page, step, entering=n == 0)
		steps = {s.field for s in page.steps}
		keys = [key_of(c) for c in page.controls]
		ours = {i for i, k in enumerate(keys) if i in steps or k in self._ours or (page.controls[i].kind == 'radio' and any(page.controls[n].kind == 'radio' and page.controls[n].name == page.controls[i].name for n in steps))}
		if page.press is None:
			self._ours = {keys[i] for i in ours if keys.count(keys[i]) == 1}
			return
		# Nothing new came up while it was filled in, and what was to be ticked is ticked. Only then is it sent.
		await asyncio.sleep(SETTLE_SECONDS)
		form = await self._still(page, entering=not page.steps)
		if any(s.tick is not None and form.controls[s.field].on != s.tick for s in page.steps):
			raise _Stop('form_changed')
		# What nobody touched is sent too. It has to stand as it did, and be true of anybody.
		for i, (c, kept) in enumerate(zip(form.controls, form.kept(self._company))):
			if i in ours:
				continue
			if (kept.on, kept.chosen) != (page.controls[i].on, page.controls[i].chosen):
				raise _Stop('form_changed')
			if not c.fair():
				raise _Stop('step_refused')
		buttons = [c for c in form.controls if c.kind == 'button' and plain(c.raw, self._company) == page.press.label]
		if len(buttons) != 1:
			raise _Stop('form_changed')
		here = await self._look()
		at = next(((f, c) for f in (here.seen.forms if here else []) for c in f.controls if c.kind == 'button' and _same(c, buttons[0])), None)
		if here is None or at is None or not press_ok(at[1].raw, here.seen.beside(*at)):
			raise _Stop('step_refused')
		self._ours = set()
		await self._act('click', buttons[0].click)

	async def success(self, recipe: Recipe) -> str:
		until = time.monotonic() + NEXT_PAGE_SECONDS
		while True:
			line = success_line(recipe.success, await page_text(self._session), self._tools.text_before_submit, self._company)
			if line:
				return line
			if self._tools.check_seen or time.monotonic() >= until:
				raise _Stop('no_success')
			await asyncio.sleep(_LOOK_EVERY)


async def replay_form(session: Any, tools: GuardedTools, known: list[KnownRecipe], values: Values, company: list[str], out: Replayed) -> None:
	"""Fill in and send the form with the first recipe whose first page is the page the browser is on. Fills `out` as it goes, so that a
	caller who cuts it off knows how far it came."""
	fit = [k for k in known if for_this_person(k.recipe, values)]
	out.runs.extend(RecipeRun(id=k.id, end='not_for_this') for k in known if k not in fit)
	if not fit:
		return
	play = Replay(session, tools, values, company)
	found = await play.find([(k.recipe, 0) for k in fit], FIRST_PAGE_SECONDS)
	if found is None:
		out.runs.extend(RecipeRun(id=k.id, end='no_fit') for k in fit)
		return
	chosen, at = fit[found[0]], found[1]
	run = RecipeRun(id=chosen.id, end='stopped', why='slow', page=at)
	out.runs.append(run)
	pages = chosen.recipe.pages
	try:
		while True:
			run.page = at
			out.started = out.started or play.touched
			try:
				await play.page(pages[at])
			finally:
				out.started = out.started or play.touched
			if at + 1 >= len(pages):
				break
			after = await play.find([(chosen.recipe, at + 1)], NEXT_PAGE_SECONDS)
			if after is None:
				raise _Stop('unknown_page')
			at = after[1]
		line = await play.success(chosen.recipe)
		run.end, run.why, run.page = 'worked', None, None
		out.report = FormReport(outcome='submitted', notes='Sent by code, with the steps known from before.', confirmation=line)
	except _Stop as stop:
		run.why = stop.why  # type: ignore[assignment]
		if tools.check_seen:
			run.end, run.why = 'in_the_way', None
