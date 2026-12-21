"""One form job: fresh browser profile, Browser Use agent, outcome, evidence."""

from __future__ import annotations

import asyncio
import base64
import logging
import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .config import OPENROUTER_BASE_URL, Settings
from browser_use import Agent, BrowserProfile, BrowserSession
from browser_use.llm.openrouter.chat import ChatOpenRouter

from .domains import allowed_domains, host_allowed
from .guard import GuardedTools
from .models import FillRequest, FillResult, FormOutcome
from .prompt import SYSTEM_EXTENSION, FormReport, build_task

log = logging.getLogger('brokerhub.browser.agent')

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
		http_referer='https://github.com/brokerhub',
		max_retries=3,
		timeout=90,
	)


async def run_fill(req: FillRequest, settings: Settings, llm: Any | None = None) -> FillResult:
	"""Run one job end to end. Never raises: every failure becomes a FillResult."""
	started = time.monotonic()
	model = req.model or settings.model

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

	if llm is None:
		if not settings.openrouter_api_key:
			return result('failed', 'OPENROUTER_API_KEY is not set on the browser service.')
		llm = make_llm(model, settings)

	try:
		domains = allowed_domains(req.url)
	except ValueError as e:
		return result('failed', f'Bad url: {e}')

	workdir = Path(tempfile.mkdtemp(prefix='brokerhub-job-'))
	session: BrowserSession | None = None
	agent: Agent | None = None
	tools = GuardedTools(req.values)
	timed_out = False
	error: str | None = None
	try:
		profile = BrowserProfile(
			headless=settings.headless,
			executable_path=settings.executable_path,
			# Fresh on-disk profile per job, deleted afterwards: nothing is shared between customers.
			user_data_dir=str(workdir / 'profile'),
			downloads_path=str(workdir / 'downloads'),
			accept_downloads=False,
			auto_download_pdfs=False,
			allowed_domains=domains,
			enable_default_extensions=False,
			captcha_solver=False,  # that watchdog only waits on Browser Use Cloud's solver; we use none
			keep_alive=True,  # we close it ourselves after taking the evidence screenshot
			window_size={'width': 1280, 'height': 900},
			viewport={'width': 1280, 'height': 900},
		)
		session = BrowserSession(browser_profile=profile)
		await asyncio.wait_for(session.start(), timeout=60)
		await _block_file_chooser(session)

		agent = Agent(
			task=build_task(req, settings.captcha_attempts),
			llm=llm,
			browser_session=session,
			tools=tools,
			use_vision=True,
			use_judge=False,
			extend_system_message=SYSTEM_EXTENSION,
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

		budget = max(10, req.timeoutSeconds - _EVIDENCE_RESERVE)
		try:
			await asyncio.wait_for(agent.run(max_steps=settings.max_steps), timeout=budget)
		except TimeoutError:
			timed_out = True
	except Exception as e:  # browser failed to start, model provider down, ...
		log.exception('job failed')
		error = f'{type(e).__name__}: {e}'[:200]

	final_url, shot, captcha_on_page = await _evidence(session)
	report = _report(agent)
	steps = agent.history.number_of_steps() if agent is not None else 0
	if session is not None:
		try:
			await asyncio.wait_for(session.kill(), timeout=15)
		except Exception:
			log.warning('browser kill failed', exc_info=True)
	shutil.rmtree(workdir, ignore_errors=True)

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
	return result(outcome, notes, final_url=final_url, shot=shot, steps=steps)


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
