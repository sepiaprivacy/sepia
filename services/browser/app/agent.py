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

from .config import OPENROUTER_BASE_URL, Settings, redact
from browser_use import Agent, BrowserSession
from browser_use.llm.openrouter.chat import ChatOpenRouter

from .domains import allowed_domains, host_allowed, on_domains, resolves_privately, search_allowed_domains
from .guard import challenge_cleared, GuardedTools, JobBudget
from .models import ListingPage, FillRequest, FillResult, FormOutcome, SearchCandidate, SearchOutcome, SearchRequest, SearchResult
from .prefill import evaluate, prefill_search_form
from .prompt import FormReport, build_task, system_extension
from .providers import BrowserProvider, make_provider
from .results import read_results
from .seen import clicked_another, picked_on_page, same_name_shown
from .search import CandidateReport, SearchReport, build_search_task, clean_candidates, decide_search_outcome, forbidden_for_search, search_system_extension

log = logging.getLogger('sepia.browser.agent')

# Seconds kept back from the job's budget for the screenshot and teardown.
_EVIDENCE_RESERVE = 15
_NOTES_MAX = 600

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


def decide_outcome(f: RunFacts) -> tuple[FormOutcome, str]:
	notes: list[str] = []
	if f.report is not None:
		outcome: FormOutcome = f.report.outcome
		notes.append(f.report.notes.strip())
		if f.report.confirmation.strip():
			notes.append(f'Confirmation: {f.report.confirmation.strip()}')
		if outcome == 'submitted' and not f.final_url_allowed:
			outcome = 'failed'
			notes.append('Final page is outside the allowed domains; not counted as submitted.')
	elif f.captcha_on_page:
		outcome = 'captcha_failed'
		notes.append('Agent did not finish; a CAPTCHA is still on the page.')
	else:
		outcome = 'failed'
		notes.append('Agent did not finish.')
	if f.timed_out:
		notes.append('Timed out.')
	if f.error:
		notes.append(f'Error: {f.error}')
	if f.refused_inputs:
		notes.append(f'Refused {f.refused_inputs} attempt(s) to type text that was not an allowed value.')
	text = ' '.join(n for n in notes if n)
	return outcome, text[:_NOTES_MAX]


def make_llm(model: str, settings: Settings) -> ChatOpenRouter:
	return ChatOpenRouter(
		model=model,
		api_key=settings.openrouter_api_key,
		base_url=OPENROUTER_BASE_URL,
		http_referer='https://github.com/sepia',
		max_retries=3,
		timeout=90,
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


async def run_fill(req: FillRequest, settings: Settings, llm: Any | None = None) -> FillResult:
	"""Run one job end to end. Never raises: every failure becomes a FillResult."""
	started = time.monotonic()
	model = req.model or settings.model
	own_mode = settings.provider == 'own'

	def result(outcome: FormOutcome, notes: str, *, final_url: str | None = None, shot: str | None = None, steps: int = 0) -> FillResult:
		return FillResult(
			outcome=outcome,
			finalUrl=final_url,
			screenshot=shot,
			notes=notes[:_NOTES_MAX],
			steps=steps,
			model=model,
			seconds=round(time.monotonic() - started, 1),
		)

	if settings.block_private and await asyncio.to_thread(resolves_privately, req.url):
		return result('failed', 'The address is not on the public internet.')
	if llm is None:
		if not settings.openrouter_api_key:
			return result('failed', 'OPENROUTER_API_KEY is not set on the browser service.')
		llm = make_llm(model, settings)

	try:
		domains = allowed_domains(req.url)
	except ValueError as e:
		return result('failed', f'Bad url: {e}')

	workdir = Path(tempfile.mkdtemp(prefix='sepia-job-'))
	provider = make_provider(settings, req.cloudCredentials)
	session: BrowserSession | None = None
	agent: Agent | None = None
	tools = GuardedTools(req.values, own_mode=own_mode, person_wait_seconds=settings.person_wait_seconds, watch=str(req.identify.get('name') or '') or None)
	timed_out = False
	error: str | None = None
	final_url: str | None = None
	shot: str | None = None
	captcha_on_page = False
	try:
		session = await provider.open(workdir, domains, req.timeoutSeconds)
		await asyncio.wait_for(session.start(), timeout=60)
		await _block_file_chooser(session)

		agent = Agent(
			task=build_task(req, settings.captcha_attempts, own_mode),
			llm=llm,
			browser_session=session,
			tools=tools,
			use_vision=True,
			use_judge=False,
			extend_system_message=system_extension(own_mode),
			initial_actions=[{'navigate': {'url': req.url, 'new_tab': False}}],
			directly_open_url=False,
			max_failures=3,
			max_actions_per_step=4,
			llm_timeout=90,
			step_timeout=120,
			enable_signal_handler=False,
			generate_gif=False,
			file_system_path=str(workdir / 'agent-fs'),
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
			final_url, shot, captcha_on_page = await _evidence(session)
		finally:
			await _close_provider(provider)
			shutil.rmtree(workdir, ignore_errors=True)

	report = _report(agent)
	steps = agent.history.number_of_steps() if agent is not None else 0

	outcome, notes = decide_outcome(
		RunFacts(
			report=report,
			timed_out=timed_out,
			error=error,
			captcha_on_page=captcha_on_page,
			final_url_allowed=final_url is not None and host_allowed(final_url, req.url),
			refused_inputs=tools.blocked_inputs,
		)
	)
	out = result(outcome, notes, final_url=final_url, shot=shot, steps=steps)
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
	return out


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
	model = req.model or settings.model
	own_mode = settings.provider == 'own'

	def result(outcome: SearchOutcome, notes: str, *, candidates: list[SearchCandidate] | None = None, final_url: str | None = None, shot: str | None = None, steps: int = 0) -> SearchResult:
		return SearchResult(outcome=outcome, candidates=candidates or [], finalUrl=final_url, screenshot=shot, notes=notes[:_NOTES_MAX], steps=steps, model=model, seconds=round(time.monotonic() - started, 1))

	if not on_domains(req.url, req.domains):
		return result('failed', 'The search URL is not on the site\'s domains.')
	if forbidden_for_search(req.url):
		return result('failed', 'The search URL is an opt-out, account or payment page.')
	if settings.block_private and await asyncio.to_thread(resolves_privately, req.url):
		return result('failed', 'The address is not on the public internet.')
	if llm is None and req.useAi:
		if not settings.openrouter_api_key:
			return result('failed', 'OPENROUTER_API_KEY is not set on the browser service.')
		llm = make_llm(model, settings)

	workdir = Path(tempfile.mkdtemp(prefix='sepia-search-'))
	provider = make_provider(settings, req.cloudCredentials)
	session: BrowserSession | None = None
	agent: Agent | None = None
	tools = GuardedTools(req.inputs.as_values(), output_model=SearchReport, url_guard=forbidden_for_search, own_mode=own_mode, person_wait_seconds=settings.person_wait_seconds)
	timed_out = False
	error: str | None = None
	final_url: str | None = None
	shot: str | None = None
	captcha_on_page = False
	read: list[CandidateReport] = []  # listings code read off the results page; the agent is then not needed
	deadline = started + req.timeoutSeconds - _EVIDENCE_RESERVE
	# One teardown for the whole job: whatever happens, the provider is closed (and the workdir removed) after
	# the evidence and the listing screenshots, even on an error, a timeout or a cancellation.
	try:
		try:
			session = await provider.open(workdir, search_allowed_domains(req.domains), req.timeoutSeconds)
			await asyncio.wait_for(session.start(), timeout=60)
			await _block_file_chooser(session)
			# Fill the site's own search form in code when we clearly can; the agent then starts on the results page.
			initial_actions = [{'navigate': {'url': req.url, 'new_tab': False}}]
			if await _prepare_search_page(session, req):
				initial_actions = []
				read = await read_results(session, req)
			if not read and req.useAi:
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

		final_url, shot, captcha_on_page = await _evidence(session)

		report: SearchReport | None = SearchReport(outcome='found', candidates=read, notes='Read from the results page.') if read else None
		if agent is not None:
			try:
				out = agent.history.get_structured_output(SearchReport)
				report = out if isinstance(out, SearchReport) else None
			except Exception:
				report = None
		steps = agent.history.number_of_steps() if agent is not None else 0
		kept = clean_candidates(report.candidates, final_url or req.url, req.domains, req.maxCandidates) if report else []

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

	if not read and not req.useAi and error is None and not captcha_on_page:
		return result('failed', 'Plain code found nothing it could read on this page.', final_url=final_url, shot=shot)
	outcome, notes = decide_search_outcome(report, len(candidates), captcha_on_page=captcha_on_page, timed_out=timed_out, error=error, refused=tools.blocked_inputs + tools.blocked_urls)
	return result(outcome, notes, candidates=candidates, final_url=final_url, shot=shot, steps=steps)


async def _prepare_search_page(session: BrowserSession, req: SearchRequest) -> bool:
	"""Open the search start page and try the site's own search form in code before the agent runs. True when the page
	is already open (so the agent must not navigate to it again); False when the agent should navigate itself. Never
	raises: a failure just leaves the agent to do it the way it always has."""
	try:
		await asyncio.wait_for(session.navigate_to(req.url), timeout=45)
	except Exception:
		log.warning('could not open the search start page', exc_info=True)
		return False
	try:
		if await prefill_search_form(session, req):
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
