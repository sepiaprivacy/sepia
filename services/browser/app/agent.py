"""One form job: fresh browser profile, Browser Use agent, outcome, evidence."""

from __future__ import annotations

import asyncio
import base64
import logging
import shutil
import tempfile
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from .config import OPENROUTER_BASE_URL, Settings, provider_preferences, redact
from browser_use import Agent, BrowserSession
from browser_use.llm.openai.chat import ChatOpenAI

from .answer import PageAnswer, found_line, look, name_sent, quote, read_answer, searched_place
from .domains import allowed_domains, host_allowed, on_domains, resolves_privately, search_allowed_domains
from .evidence import clean, confirmation_sentence, link_expired, page_text, quote_in_values, quote_on_page, reads_as_confirmation, reads_as_failure
from .guard import challenge_cleared, challenge_present, GuardedTools, JobBudget
from .meter import Meter, MeteredOpenRouter, meter_of
from .models import ID_DEMANDS, JobKind, ListingPage, FillRequest, FillResult, FormOutcome, Missing, SearchCandidate, SearchOutcome, SearchProof, SearchRequest, SearchResult, Why
from .prefill import evaluate, prefill_search_form
from .prompt import FormReport, build_task, system_extension
from .providers import BrowserProvider, make_provider
from .results import read_results
from .seen import clicked_another, picked_on_page, same_name_shown, wanted_record
from .search import CandidateReport, SearchReport, build_search_task, clean_candidates, decide_search_outcome, forbidden_for_search, search_system_extension

log = logging.getLogger('sepia.browser.agent')

# Seconds kept back from the job's budget for the screenshot and teardown.
_EVIDENCE_RESERVE = 15
_NOTES_MAX = 600
# What the name can be typed into on a search form.
_NAME_FIELDS = {'firstName', 'lastName', 'fullName'}

# Clicking a file input (or its label, or input.click() from script) never opens a file chooser.
_NO_FILE_CHOOSER_JS = r"""
(() => {
  const block = (e) => {
    const t = e.target;
    if (t && t.tagName === 'INPUT' && String(t.type).toLowerCase() === 'file') {
      e.preventDefault(); e.stopImmediatePropagation();
    }
  };
  document.addEventListener('click', block, true);
  try {
    const orig = HTMLInputElement.prototype.showPicker;
    if (orig) HTMLInputElement.prototype.showPicker = function (...a) {
      if (String(this.type).toLowerCase() === 'file') throw new DOMException('File uploads are disabled', 'NotAllowedError');
      return orig.apply(this, a);
    };
  } catch (_) {}
  try { delete window.showOpenFilePicker; window.showOpenFilePicker = undefined; } catch (_) {}
})();
"""

_CAPTCHA_PRESENT_JS = r"""
(() => !!document.querySelector(
  'iframe[src*="hcaptcha.com"], iframe[src*="/recaptcha/"], iframe[src*="recaptcha.net"], ' +
  'iframe[src*="challenges.cloudflare.com"], .h-captcha, .g-recaptcha, .cf-turnstile'
))()
"""


@dataclass
class RunFacts:
	"""What we observed, independent of what the model said. Input to `decide_outcome`."""

	report: FormReport | None
	timed_out: bool
	error: str | None
	captcha_on_page: bool
	final_url_allowed: bool
	refused_inputs: int
	kind: JobKind = 'form'
	# What a person could read on the final page, and the same reading taken just before the last button press. Both
	# are the visible text only (evidence.page_text), so "new since the press" compares like with like.
	page_text: str = ''
	text_before_submit: str = ''
	# Every value the run was given to type. A "confirmation" that is one of them is our own input coming back.
	values: tuple[str, ...] = ()
	has_screenshot: bool = True
	# A button was pressed after the last typed value: the form may have been sent.
	submit_pressed: bool = False
	# A visible human check is still on the final page.
	challenge_on_page: bool = False
	steps: int = 0
	# Our side failed (the browser did not start, the model never answered): a short fixed reason, else ''.
	ours: str = ''
	over_cost: bool = False


@dataclass
class Decision:
	outcome: FormOutcome
	notes: str
	confirmation: str = ''
	reason: str = ''
	missing: tuple[Missing, ...] = ()


def _confirmed(f: RunFacts, quote: str) -> str:
	"""Why a reported `submitted` is not proven, or '' when it is. Checked by code, never taken from the model."""
	if not f.final_url_allowed:
		return 'off_domain'
	if not f.has_screenshot:
		return 'no_screenshot'
	if f.challenge_on_page:
		return 'human_check_on_page'
	if not quote:
		return 'no_confirmation'
	if not quote_on_page(quote, f.page_text):
		return 'confirmation_not_on_page'
	if quote_in_values(quote, f.values):
		return 'confirmation_is_our_input'
	if reads_as_failure(quote):
		return 'confirmation_is_an_error'
	if f.submit_pressed:
		# The confirmation must be something the press produced, not text that was on the form all along.
		return 'confirmation_not_new' if quote_on_page(quote, f.text_before_submit) else ''
	if f.kind == 'confirm':
		# A link that simply confirms: nothing was pressed, so nothing on the page is "new". The sentence the model
		# picked must itself say that something was done.
		return '' if reads_as_confirmation(quote) else 'page_does_not_confirm'
	return 'submit_not_pressed'


_UNPROVEN: dict[str, str] = {
	'off_domain': 'The final page is outside the allowed domains.',
	'no_screenshot': 'No screenshot of the final page could be taken.',
	'human_check_on_page': 'A human check is still on the page.',
	'no_confirmation': 'The agent reported no confirmation text.',
	'confirmation_not_on_page': 'The confirmation the agent reported is not in the visible text of the final page.',
	'confirmation_is_our_input': 'The text the agent reported is a value this run typed, not something the site said.',
	'confirmation_is_an_error': 'The text the agent reported reads as an error message.',
	'confirmation_not_new': 'The text the agent reported was on the page before anything was pressed.',
	'page_does_not_confirm': 'The text the agent reported does not say the request is confirmed.',
	'submit_not_pressed': 'No button was pressed after the last value was typed.',
}


def decide_outcome(f: RunFacts) -> Decision:
	"""The outcome, decided by code from what was observed. `submitted` needs evidence: a confirmation quoted word for
	word from the visible text of the final page, new since the button press, with a screenshot and no human check
	left. A run that claims more than it can show, and may have sent something, is `unconfirmed`: retried later, listed
	for the operator, never reported as done. A form the agent claims to have sent without pressing a button was not
	sent: that is `failed`. A confirmation page that says its link is dead is `failed` whatever else it says."""
	notes: list[str] = []
	confirmation = ''
	reason = ''
	missing: tuple[Missing, ...] = ()
	if f.report is not None:
		outcome: FormOutcome = f.report.outcome
		missing = tuple(dict.fromkeys(f.report.missing))
		quote = f.report.confirmation.strip()
		if outcome == 'submitted' and f.kind == 'confirm' and link_expired(f.page_text):
			outcome = 'failed'
			reason = 'link_expired'
			notes.append('Not counted as confirmed: the page says the link no longer works.')
		elif outcome == 'submitted' and f.kind == 'form' and not f.submit_pressed:
			# Code saw every click: with no button pressed after the last value, nothing left the browser.
			outcome = 'failed'
			reason = 'submit_not_pressed'
			notes.append(f'Not submitted: {_UNPROVEN[reason]}')
		elif outcome == 'submitted':
			reason = _confirmed(f, quote)
			if reason:
				outcome = 'unconfirmed'
				notes.append(f'Not counted as submitted: {_UNPROVEN[reason]}')
			else:
				confirmation = clean(quote)
				notes.append('The page confirmed the request.')
		elif outcome == 'needs_id' and not ID_DEMANDS.intersection(missing):
			# A date of birth, a phone number or an unnamed demand is not an identity document.
			outcome = 'blocked'
			reason = 'missing_data'
		elif outcome == 'failed' and f.kind == 'confirm' and link_expired(f.page_text):
			reason = 'link_expired'
		if outcome in ('blocked', 'needs_id') and not reason:
			reason = 'id_demanded' if outcome == 'needs_id' else 'missing_data' if missing else 'blocked'
		if missing:
			notes.append(f'The form asked for: {", ".join(m.replace("_", " ") for m in missing)}.')
		if confirmation:
			notes.append(f'Page showed: "{confirmation}".')
		if f.report.notes.strip():
			notes.append(f'Agent note: {clean(f.report.notes)}')
	elif f.ours:
		outcome = 'unavailable'
		reason = f.ours
		notes.append('The browser service could not run this job; the site was not at fault.')
	elif f.challenge_on_page or (f.captcha_on_page and not f.submit_pressed):
		# A human check still showing is what stopped the run, whatever was clicked on the way.
		outcome = 'captcha_failed'
		reason = 'human_check'
		notes.append('Agent did not finish; a CAPTCHA is still on the page.')
	elif f.submit_pressed:
		outcome = 'unconfirmed'
		reason = 'ended_after_submit'
		notes.append('The run ended after a button was pressed; the request may have been sent.')
	elif f.timed_out and f.steps == 0:
		outcome = 'unavailable'
		reason = 'timeout_before_start'
		notes.append('The job ran out of time before the agent took a step.')
	else:
		outcome = 'failed'
		reason = 'cost_limit' if f.over_cost else 'timeout' if f.timed_out else 'no_report'
		notes.append('Agent did not finish.')
	if f.over_cost:
		notes.append('Stopped at the ceiling for one job (model cost or tokens).')
	if f.timed_out:
		notes.append('Timed out.')
	if f.error:
		notes.append(f'Error: {f.error}')
	if f.refused_inputs:
		notes.append(f'Refused {f.refused_inputs} attempt(s) to type or select something that was not an allowed value.')
	text = ' '.join(n for n in notes if n)
	return Decision(outcome=outcome, notes=text[:_NOTES_MAX], confirmation=confirmation, reason=reason, missing=missing)


def make_llm(model: str, settings: Settings) -> MeteredOpenRouter | ChatOpenAI:
	# The only place a model client is made.
	if settings.model_base_url:
		# Any OpenAI-compatible server (MODEL_BASE_URL): the person's own. Local servers such as Ollama take any key,
		# but the client insists on one; the OpenRouter key is never sent there, and no OpenRouter field is. A local
		# model answers slowly: allow it more time. It reports no cost, so nothing is metered for it.
		return ChatOpenAI(model=model, api_key=settings.model_api_key or 'not-needed', base_url=settings.model_base_url, max_retries=2, timeout=300)
	# OpenRouter: every request carries the provider rules (no data collection, zero retention, the allow-list:
	# prompts and screenshots show the customer's data), and no header that says which app is calling. When no
	# provider meets the rules the call fails and the job ends as `unavailable`. `usage.include` makes OpenRouter
	# report the cost of each call.
	extra_body: dict[str, Any] = {'usage': {'include': True}, 'provider': provider_preferences(settings)}
	return MeteredOpenRouter(
		model=model,
		api_key=settings.openrouter_api_key,
		base_url=OPENROUTER_BASE_URL,
		max_retries=3,
		timeout=90,
		extra_body=extra_body,
	)


async def _run_with_budget(coro: Any, budget: JobBudget) -> None:
	"""Await `coro` and cancel it when the job's own budget runs out. Time the person waits is not counted."""
	task = asyncio.ensure_future(coro)
	try:
		while True:
			if task.done():
				return task.result()
			remaining = budget.remaining()
			if remaining <= 0:
				# A person is passing a human check: the clock is stopped until wait_for_person returns.
				if budget.person_waiting:
					await asyncio.sleep(0.1)
					continue
				raise TimeoutError
			done, _ = await asyncio.wait({task}, timeout=remaining)
			if task in done:
				return task.result()
	finally:
		if not task.done():
			task.cancel()
			try:
				await task
			except (asyncio.CancelledError, Exception):
				pass


# A page opened from a confirmation link still wants a click when it shows one of these.
_CONFIRM_BUTTON_JS = r"""
(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    return r.width > 4 && r.height > 4 && c.visibility !== 'hidden' && c.display !== 'none';
  };
  const label = (el) => String(el.innerText || el.value || el.getAttribute('aria-label') || '').trim().toLowerCase();
  const wants = /\b(confirm|verify|submit|remove|opt[ -]?out|delete|continue|yes)\b/;
  return [...document.querySelectorAll('button, input[type=submit], input[type=button], [role=button], a')]
    .some((el) => visible(el) && wants.test(label(el)) && label(el).length < 60);
})()
"""


async def _read_confirmation(session: BrowserSession, req: FillRequest) -> tuple[bool, FormReport | None]:
	"""Open a confirmation link once, in code, and read what the page says. Returns (page is open, report). A page that
	plainly confirms, or plainly says the link is dead, needs no model at all; anything else is left to the agent,
	which continues on the page already open so a one-time link is never visited twice."""
	try:
		await asyncio.wait_for(session.navigate_to(req.url), timeout=45)
	except Exception:
		log.warning('could not open the confirmation link in code; the agent will try', exc_info=True)
		return False, None
	try:
		if not await challenge_cleared(session):
			return True, None
		text = await page_text(session)
		if link_expired(text):
			return True, FormReport(outcome='failed', notes='The page says this link no longer works.')
		sentence = confirmation_sentence(text)
		if sentence and not await evaluate(session, _CONFIRM_BUTTON_JS):
			return True, FormReport(outcome='submitted', notes='Read by code: the page confirms the request.', confirmation=sentence)
	except Exception:
		log.warning('could not read the confirmation page in code; the agent will try', exc_info=True)
	return True, None


async def run_fill(req: FillRequest, settings: Settings, llm: Any | None = None) -> FillResult:
	"""Run one job end to end. Never raises: every failure becomes a FillResult."""
	started = time.monotonic()
	model = req.model or settings.model
	own_mode = settings.provider == 'own'
	meter = Meter()
	tools = GuardedTools(req.values, own_mode=own_mode, person_wait_seconds=settings.person_wait_seconds, watch=str(req.identify.get('name') or '') or None, record=wanted_record(req.identify, req.values))

	def result(outcome: FormOutcome, notes: str, *, final_url: str | None = None, shot: str | None = None, steps: int = 0, confirmation: str = '', reason: str = '', missing: tuple[Missing, ...] = ()) -> FillResult:
		return FillResult(
			outcome=outcome,
			finalUrl=final_url,
			screenshot=shot,
			notes=notes[:_NOTES_MAX],
			steps=steps,
			model=model,
			seconds=round(time.monotonic() - started, 1),
			kind=req.kind,
			confirmation=confirmation,
			filled=list(tools.filled),
			submitPressed=tools.submit_pressed,
			missing=list(missing),
			reason=reason,
			costUsd=meter.cost_usd,
			promptTokens=meter.prompt_tokens,
			completionTokens=meter.completion_tokens,
		)

	if settings.block_private and await asyncio.to_thread(resolves_privately, req.url):
		return result('failed', 'The address is not on the public internet.', reason='private_address')
	if llm is None:
		problem = settings.model_problem(model)
		if problem:
			return result('unavailable', problem, reason='no_model_key')
		llm = make_llm(model, settings)
	meter = meter_of(llm, settings.max_cost_usd, settings.max_tokens)

	try:
		domains = allowed_domains(req.url)
	except ValueError as e:
		return result('failed', f'Bad url: {e}', reason='bad_url')

	workdir = Path(tempfile.mkdtemp(prefix='sepia-job-'))
	provider = make_provider(settings, req.cloudCredentials)
	session: BrowserSession | None = None
	agent: Agent | None = None
	timed_out = False
	error: str | None = None
	opened = False
	read: FormReport | None = None  # a confirmation page code could read by itself
	final_url: str | None = None
	shot: str | None = None
	captcha_on_page = False
	text = ''
	challenge = False

	async def over_ceiling() -> bool:
		return meter.over_ceiling

	try:
		session = await provider.open(workdir, domains, req.timeoutSeconds)
		await asyncio.wait_for(session.start(), timeout=60)
		await _block_file_chooser(session)
		opened = True

		initial_actions = [{'navigate': {'url': req.url, 'new_tab': False}}]
		if req.kind == 'confirm':
			page_open, read = await _read_confirmation(session, req)
			if page_open:
				initial_actions = []
			# Code read the page and no agent runs, so no action would record it. Without the page, the caller is
			# not told how many people of that name it showed, and a plain "confirmed" would count for nothing.
			if read is not None and req.identify:
				await tools.remember_page(session)
		if read is None:
			agent = Agent(
				task=build_task(req, settings.captcha_attempts, own_mode),
				llm=llm,
				browser_session=session,
				tools=tools,
				use_vision=True,
				use_judge=False,
				extend_system_message=system_extension(own_mode),
				initial_actions=initial_actions,
				directly_open_url=False,
				max_failures=3,
				max_actions_per_step=4,
				llm_timeout=90,
				step_timeout=120,
				enable_signal_handler=False,
				generate_gif=False,
				file_system_path=str(workdir / 'agent-fs'),
				register_should_stop_callback=over_ceiling,
			)
			agent.tools.set_coordinate_clicking(settings.coordinate_clicks)

			budget = JobBudget(max(10, req.timeoutSeconds - _EVIDENCE_RESERVE))
			tools.set_budget(budget)
			try:
				await _run_with_budget(agent.run(max_steps=settings.max_steps), budget)
			except TimeoutError:
				timed_out = True
	except Exception as e:  # browser failed to start, model provider down, ...
		error = redact(f'{type(e).__name__}: {e}', settings)[:200]
		if settings.provider == 'cdp':
			log.error('job failed: %s', error)  # the traceback can carry the CDP address and headers
		else:
			log.exception('job failed')
	finally:
		# Evidence first, then teardown: the provider must be closed after a success, an error and a timeout alike.
		try:
			if opened and session is not None:
				text = await page_text(session)
				challenge = await challenge_present(session)
			final_url, shot, captcha_on_page = await _evidence(session)
		finally:
			await _close_provider(provider)
			shutil.rmtree(workdir, ignore_errors=True)

	report = read or _report(agent)
	steps = agent.history.number_of_steps() if agent is not None else 0
	answered = _model_steps(agent)
	# Ours, not the site's: the browser never started, or the model never answered (no key, no credit, provider down).
	ours = 'browser_error' if not opened else 'model_error' if meter.provider_down else 'browser_error' if error and answered == 0 else ''

	d = decide_outcome(
		RunFacts(
			report=report,
			timed_out=timed_out,
			error=error,
			captcha_on_page=captcha_on_page,
			final_url_allowed=final_url is not None and final_url.startswith('http') and host_allowed(final_url, req.url),
			refused_inputs=tools.blocked_inputs,
			kind=req.kind,
			page_text=text,
			text_before_submit=tools.text_before_submit,
			values=_supplied(req.values),
			has_screenshot=shot is not None,
			submit_pressed=tools.submit_pressed,
			challenge_on_page=challenge,
			steps=answered,
			ours=ours,
			over_cost=meter.over_ceiling,
		)
	)
	notes = d.notes if not meter.last_error or d.outcome == 'submitted' else f'{d.notes} Model: {meter.last_error}.'
	out = result(d.outcome, notes, final_url=final_url, shot=shot, steps=steps, confirmation=d.confirmation, reason=d.reason, missing=d.missing)
	# What code saw, whatever the model says: the values that were typed, and what the pages printed.
	out.typedKeys = sorted(tools.typed_keys)
	# Only when every page of the run was read: a page nobody saw may have been the one with the list of people.
	if req.identify and tools.pages and not tools.pages_missed:
		out.sameNameShown = same_name_shown(str(req.identify.get('name', '')), tools.pages)
	# Which record the run chose, as it reported it, and whether a page of the run printed such a record. The caller
	# checks it against the listing that was approved.
	if report is not None and req.identify:
		out.picked, out.fitting = report.picked, max(0, report.fitting)
		out.pickedOnPage = report.picked is not None and picked_on_page(report.picked, tools.pages) and not clicked_another(report.picked, tools.clicked)
	# Clicks the guard refused because they were inside another person's record. None went through; the count says a
	# list of people was there and the run reached for the wrong one.
	out.otherRecordClicks = tools.refused_records
	return out


def _supplied(values: dict[str, str | list[str]]) -> tuple[str, ...]:
	"""Every string the run was given, flat."""
	return tuple(v for value in values.values() for v in (value if isinstance(value, list) else [value]) if v.strip())


async def _close_provider(provider: BrowserProvider) -> None:
	"""Close the chosen provider whatever happened. Never raises."""
	try:
		await asyncio.wait_for(provider.close(), timeout=20)
	except Exception:
		log.warning('browser teardown failed', exc_info=True)


# Pause before each listing screenshot: gentle on the site, and lets the page settle.
LISTING_PAUSE_SECONDS = 2.0


# A search that ended like this never got its answer from the site, so another browser may still get one.
_TRY_ELSEWHERE = ('blocked', 'captcha_failed', 'failed')
# Not worth starting another browser with less time than this left.
_MIN_ATTEMPT_SECONDS = 60


async def run_search(req: SearchRequest, settings: Settings, llm: Any | None = None) -> SearchResult:
	"""Search one site with BROWSER_PROVIDER, then with each of BROWSER_SEARCH_FALLBACKS while the site turns us away.
	All attempts share the request's one time budget. Only searches move on: they read and change nothing, while a form
	that may already have been submitted must never be sent twice. Never raises."""
	started = time.monotonic()
	if req.readUrls:
		return await _read_listings(req, settings)
	tried: list[str] = []
	for name in dict.fromkeys((settings.provider, *settings.search_fallbacks)):
		left = int(req.timeoutSeconds - (time.monotonic() - started))
		if tried and left < _MIN_ATTEMPT_SECONDS:
			break
		attempt = req.model_copy(update={'timeoutSeconds': left}) if tried else req
		res = await _search_once(attempt, replace(settings, provider=name), llm)
		tried.append(name)
		log.info('search with %s browser -> %s', name, res.outcome)
		if res.outcome not in _TRY_ELSEWHERE:
			break
	if len(tried) > 1:
		res = res.model_copy(update={'notes': f'{res.notes} (browsers tried: {", ".join(tried)})'[-_NOTES_MAX:], 'seconds': round(time.monotonic() - started, 1)})
	return res


async def _search_once(req: SearchRequest, settings: Settings, llm: Any | None = None) -> SearchResult:
	"""Search one people-search site. Never raises. Never submits anything but the site's search; never types anything
	but the search inputs; never leaves the site's domains; never visits opt-out, account or payment pages."""
	started = time.monotonic()
	started_at = int(time.time() * 1000)
	model = req.model or settings.model
	own_mode = settings.provider == 'own'

	meter = Meter()
	typed: set[str] = set()  # fields of the site's search that were filled in: the place is only claimed when it was asked
	said = PageAnswer()

	def result(outcome: SearchOutcome, notes: str, *, candidates: list[SearchCandidate] | None = None, final_url: str | None = None, shot: str | None = None, steps: int = 0, reason: str = '', why: Why | None = None) -> SearchResult:
		reached = bool(final_url and final_url.startswith('http'))
		return SearchResult(
			outcome=outcome, candidates=candidates or [], finalUrl=final_url, screenshot=shot, notes=notes[:_NOTES_MAX], steps=steps, model=model,
			seconds=round(time.monotonic() - started, 1), reason=reason, costUsd=meter.cost_usd, promptTokens=meter.prompt_tokens, completionTokens=meter.completion_tokens, why=why,
			proof=SearchProof(
				startUrl=req.url,
				finalUrl=final_url if reached else None,
				pageTitle=quote(said.title),
				searchedName=req.inputs.search_name(),
				# A name in the address counts only once a page came back.
				nameSent=bool(typed & _NAME_FIELDS) or (reached and name_sent(req, typed)),
				searchedPlace=str(searched_place(req, typed)) or None,
				startedAt=started_at,
				finishedAt=int(time.time() * 1000),
				answer=quote(said.text),
				httpStatus=said.status or None,
				browser=settings.provider,
			),
		)

	if not on_domains(req.url, req.domains):
		return result('failed', 'The search URL is not on the site\'s domains.', why='not_opened')
	if forbidden_for_search(req.url):
		return result('failed', 'The search URL is an opt-out, account or payment page.', why='not_opened')
	if settings.block_private and await asyncio.to_thread(resolves_privately, req.url):
		return result('failed', 'The address is not on the public internet.', why='not_opened')
	# Code reads the page first, so a missing model only means that there is no second step to fall back on.
	problem = settings.model_problem(model) if llm is None and req.useAi else None
	use_ai = req.useAi and problem is None
	if llm is None and use_ai:
		llm = make_llm(model, settings)
	if llm is not None:
		meter = meter_of(llm, settings.max_cost_usd, settings.max_tokens)

	async def over_ceiling() -> bool:
		return meter.over_ceiling

	workdir = Path(tempfile.mkdtemp(prefix='sepia-search-'))
	provider = make_provider(settings, req.cloudCredentials)
	session: BrowserSession | None = None
	agent: Agent | None = None
	tools = GuardedTools(req.inputs.as_values(), output_model=SearchReport, url_guard=forbidden_for_search, own_mode=own_mode, person_wait_seconds=settings.person_wait_seconds)
	timed_out = False
	error: str | None = None
	final_url: str | None = None
	shot: str | None = None
	page_open = False
	read: list[CandidateReport] = []  # listings code read off the results page; the agent is then not needed
	opened = False
	deadline = started + req.timeoutSeconds - _EVIDENCE_RESERVE
	# One teardown for the whole job: whatever happens, the provider is closed (and the workdir removed) after
	# the evidence and the listing screenshots, even on an error, a timeout or a cancellation.
	try:
		try:
			session = await provider.open(workdir, search_allowed_domains(req.domains), req.timeoutSeconds)
			await asyncio.wait_for(session.start(), timeout=60)
			await _block_file_chooser(session)
			opened = True
			# Fill the site's own search form in code when we clearly can; the agent then starts on the results page.
			initial_actions = [{'navigate': {'url': req.url, 'new_tab': False}}]
			page_open = await _prepare_search_page(session, req, typed)
			if page_open:
				initial_actions = []
				read = await read_results(session, req)
				if not read:
					said = await read_answer(session, req, searched_place(req, typed), name_sent(req, typed))
			# A page that plainly says "no results" for this name needs no model to say it again.
			if not read and use_ai and said.kind != 'none':
				agent = Agent(
					task=build_search_task(req, settings.captcha_attempts, own_mode),
					llm=llm,
					browser_session=session,
					tools=tools,
					use_vision=True,
					use_judge=False,
					extend_system_message=search_system_extension(own_mode),
					initial_actions=initial_actions,
					directly_open_url=False,
					max_failures=3,
					max_actions_per_step=3,
					llm_timeout=90,
					step_timeout=120,
					enable_signal_handler=False,
					generate_gif=False,
					file_system_path=str(workdir / 'agent-fs'),
					register_should_stop_callback=over_ceiling,
				)
				agent.tools.set_coordinate_clicking(settings.coordinate_clicks)
				# Half the budget for searching; the rest is for the listing screenshots.
				budget = JobBudget(max(10, int((deadline - time.monotonic()) * 0.6)))
				tools.set_budget(budget)
				try:
					await _run_with_budget(agent.run(max_steps=min(settings.max_steps, 25)), budget)
				except TimeoutError:
					timed_out = True
		except Exception as e:
			error = redact(f'{type(e).__name__}: {e}', settings)[:200]
			if settings.provider == 'cdp':
				log.error('search job failed: %s', error)  # the traceback can carry the CDP address and headers
			else:
				log.exception('search job failed')

		if session is not None and opened and agent is not None:
			typed |= tools.typed_keys | set(tools.filled)
			said = await read_answer(session, req, searched_place(req, typed), name_sent(req, typed))
		final_url, shot, _ = await _evidence(session)

		report: SearchReport | None = SearchReport(outcome='found', candidates=read, notes='Read from the results page.') if read else None
		if agent is not None:
			try:
				out = agent.history.get_structured_output(SearchReport)
				report = out if isinstance(out, SearchReport) else None
			except Exception:
				report = None
		steps = agent.history.number_of_steps() if agent is not None else 0
		kept = clean_candidates(report.candidates, final_url or req.url, req.domains, req.maxCandidates) if report else []

		if kept and session is not None:
			said = await _what_found_it(session, kept[0].name)
		# Code, not the model, opens each listing and takes its screenshot.
		candidates: list[SearchCandidate] = []
		for c in kept:
			listing_shot: str | None = None
			if session is not None and len(candidates) < req.maxScreenshots and time.monotonic() < deadline - 10:
				listing_shot = await _listing_screenshot(session, c.listing_url, req.domains)
			candidates.append(SearchCandidate(listingUrl=c.listing_url, name=c.name, age=c.age, locations=c.locations, relatives=c.relatives, phones=c.phones, screenshot=listing_shot))
	finally:
		await _close_provider(provider)
		shutil.rmtree(workdir, ignore_errors=True)

	if not read and not use_ai and error is None and said.kind is None:
		notes = 'Plain code found nothing it could read on this page.' if page_open else 'The page could not be opened.'
		# A missing setting is ours to fix: the caller keeps it off the site's record and does not try again.
		return result('failed', f'{notes} No model could be asked: {problem}' if problem else notes, final_url=final_url, shot=shot, reason='no_model_key' if problem else '', why='not_opened' if not page_open else 'no_model' if problem else said.why or 'no_answer')
	outcome, notes = decide_search_outcome(report, len(candidates), page=said.kind, timed_out=timed_out, error=error, refused=tools.blocked_inputs + tools.blocked_urls)
	# Ours, not the site's: the browser never started, or the model never answered. The caller keeps it off the site's record.
	ours = 'browser_error' if not opened else 'model_error' if meter.provider_down and report is None else ''
	why: Why | None = None
	if outcome not in ('found', 'none'):
		if said.kind == outcome:
			why = said.why
		elif outcome == 'blocked' and report is not None and report.candidates:
			why = 'no_link'
		elif outcome == 'failed':
			opened_page = bool(final_url and final_url.startswith('http'))
			why = 'broke' if error else 'not_opened' if not opened_page else 'timed_out' if timed_out else said.why or 'no_answer'
	return result(outcome, notes, candidates=candidates, final_url=final_url, shot=shot, steps=steps, reason=ours, why=why)


async def _what_found_it(session: BrowserSession, name: str) -> PageAnswer:
	"""The title of the results page and the line on it that shows the first listing, for the proof. Never raises."""
	try:
		view = await asyncio.wait_for(look(session), timeout=10)
		return PageAnswer(text=found_line(view, name), title=view.title, status=view.status)
	except Exception:
		log.warning('could not read the results page for the proof', exc_info=True)
		return PageAnswer()


async def _prepare_search_page(session: BrowserSession, req: SearchRequest, typed: set[str] | None = None) -> bool:
	"""Open the search start page and try the site's own search form in code before the agent runs. True when the page
	is already open (so the agent must not navigate to it again); False when the agent should navigate itself. Never
	raises: a failure just leaves the agent to do it the way it always has."""
	try:
		await asyncio.wait_for(session.navigate_to(req.url), timeout=45)
	except Exception:
		log.warning('could not open the search start page', exc_info=True)
		return False
	try:
		if await prefill_search_form(session, req, typed):
			log.info('filled the search form in code before the agent')
	except Exception:
		log.warning('search form prefill failed; the agent will try', exc_info=True)
	return True


_PAGE_TEXT_MAX = 6000


async def _read_listings(req: SearchRequest, settings: Settings) -> SearchResult:
	"""Open listing pages of one site and return what they show. Plain code: nothing is typed, clicked or sent to a
	model. Pages behind a human check, off the site, or on an opt-out, account or payment address are left out."""
	started = time.monotonic()
	pages: list[ListingPage] = []
	error: str | None = None
	workdir = Path(tempfile.mkdtemp(prefix='sepia-read-'))
	provider = make_provider(settings, req.cloudCredentials)
	try:
		session = await provider.open(workdir, search_allowed_domains(req.domains), req.timeoutSeconds)
		await asyncio.wait_for(session.start(), timeout=60)
		await _block_file_chooser(session)
		for url in req.readUrls:
			if time.monotonic() - started > req.timeoutSeconds - 20:
				break
			if settings.block_private and await asyncio.to_thread(resolves_privately, url):
				continue
			shot = await _listing_screenshot(session, url, req.domains)
			if shot is None or not await challenge_cleared(session):
				continue
			text = await evaluate(session, 'document.body ? document.body.innerText : ""')
			pages.append(ListingPage(url=url, finalUrl=await _final_url(session), text=str(text or '')[:_PAGE_TEXT_MAX], screenshot=shot))
	except Exception as e:
		error = redact(f'{type(e).__name__}: {e}', settings)[:200]
		log.error('could not read listings: %s', error)
	finally:
		await _close_provider(provider)
		shutil.rmtree(workdir, ignore_errors=True)
	return SearchResult(outcome='found' if pages else 'failed', candidates=[], finalUrl=None, screenshot=None, notes=error or f'Read {len(pages)} of {len(req.readUrls)} listing pages.', steps=0, model='', seconds=round(time.monotonic() - started, 1), pages=pages)


async def _final_url(session: BrowserSession) -> str | None:
	"""The address the browser is on now, so the caller can tell a listing's page from wherever a redirect led."""
	try:
		return await asyncio.wait_for(session.get_current_page_url(), timeout=10)
	except Exception:
		return None


async def _listing_screenshot(session: BrowserSession, url: str, domains: list[str]) -> str | None:
	if not on_domains(url, domains) or forbidden_for_search(url):
		return None
	try:
		await asyncio.sleep(LISTING_PAUSE_SECONDS)
		await asyncio.wait_for(session.navigate_to(url), timeout=30)
		landed = await asyncio.wait_for(session.get_current_page_url(), timeout=10)
		if not on_domains(landed, domains) or forbidden_for_search(landed):
			return None
		png = await asyncio.wait_for(session.take_screenshot(format='png'), timeout=15)
		return base64.b64encode(png).decode('ascii')
	except Exception:
		log.warning('could not screenshot a listing', exc_info=True)
		return None


def _model_steps(agent: Agent | None) -> int:
	"""Steps the model itself answered. Step 0 is our own opening of the page, not the model's."""
	if agent is None:
		return 0
	try:
		return sum(1 for h in agent.history.history if h.model_output is not None and getattr(h.metadata, 'step_number', 1) > 0)
	except Exception:
		return 0


def _report(agent: Agent | None) -> FormReport | None:
	if agent is None:
		return None
	try:
		out = agent.history.get_structured_output(FormReport)
	except Exception:
		return None
	return out if isinstance(out, FormReport) else None


async def _block_file_chooser(session: BrowserSession) -> None:
	try:
		await session._cdp_add_init_script(_NO_FILE_CHOOSER_JS)
		cdp = await session.get_or_create_cdp_session()
		await cdp.cdp_client.send.Page.setInterceptFileChooserDialog(params={'enabled': True}, session_id=cdp.session_id)
	except Exception:
		log.warning('could not install the file-chooser block', exc_info=True)


async def _evidence(session: BrowserSession | None) -> tuple[str | None, str | None, bool]:
	if session is None:
		return None, None, False
	final_url: str | None = None
	shot: str | None = None
	captcha = False
	try:
		final_url = await asyncio.wait_for(session.get_current_page_url(), timeout=10)
	except Exception:
		log.warning('could not read final url', exc_info=True)
	try:
		await asyncio.wait_for(session.remove_highlights(), timeout=5)
	except Exception:
		pass
	try:
		png = await asyncio.wait_for(session.take_screenshot(format='png'), timeout=15)
		shot = base64.b64encode(png).decode('ascii')
	except Exception:
		log.warning('could not take screenshot', exc_info=True)
	try:
		cdp = await asyncio.wait_for(session.get_or_create_cdp_session(), timeout=5)
		res = await asyncio.wait_for(
			cdp.cdp_client.send.Runtime.evaluate(params={'expression': _CAPTCHA_PRESENT_JS, 'returnByValue': True}, session_id=cdp.session_id),
			timeout=5,
		)
		captcha = bool(res.get('result', {}).get('value'))
	except Exception:
		pass
	return final_url, shot, captcha
