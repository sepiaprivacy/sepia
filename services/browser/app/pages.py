"""POST /page: open one listing's own page and bring back what a person can read on it, with its picture.

Plain code, no model. One page is opened and looked at; nothing is typed or clicked. The text and the picture are of the
same moment, and every line says whether it is main text, so whoever checks a fact later (`textHash` names this copy)
does not take a "people also viewed" box for the listing."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import shutil
import tempfile
import time
from pathlib import Path

from .config import Settings, redact
from browser_use import BrowserSession

from .agent import _block_file_chooser, _close_provider
from .answer import BLOCKS_MAX, PageAnswer, PageView, check_page, in_the_way, look, quote
from .check import _picture
from .domains import on_domains, resolves_privately, search_allowed_domains
from .guard import challenge_cleared
from .models import LineKind, PageLine, PageOutcome, PageProof, PageRequest, PageResult, PageWhy
from .providers import make_provider
from .search import forbidden_for_search

log = logging.getLogger('sepia.browser.pages')

_OPEN_SECONDS = 45
# A page is taken once it reads the same twice in a row, or after this many looks.
_LOOKS = 6
_LOOK_EVERY_SECONDS = 1.0
_TEXT_MAX = 20_000


def page_lines(view: PageView) -> tuple[list[PageLine], bool]:
	"""The visible text as lines, and whether some of it was left out."""
	out: list[PageLine] = []
	size = 0
	for text, main in view.blocks:
		kind: LineKind = 'button' if main is None else 'main' if main else 'side'
		for raw in text.split('\n'):
			# Neither half a character nor a null byte can be stored or sent on.
			line = ' '.join(raw.replace('\x00', ' ').encode('utf-8', 'ignore').decode('utf-8').split())
			if not line:
				continue
			room = _TEXT_MAX - size
			out.append(PageLine(text=line[:room], kind=kind))
			if len(line) >= room:
				return out, True
			size += len(line) + 1
	return out, len(view.blocks) >= BLOCKS_MAX


def text_hash(lines: list[PageLine]) -> str:
	return hashlib.sha256('\n'.join(line.text for line in lines).encode()).hexdigest()


async def _settled(session: BrowserSession) -> PageView:
	"""The page once it has stopped changing. A human check that goes away by itself is waited for, untouched."""
	view = await look(session)
	if await check_page(session):
		await challenge_cleared(session, present=check_page)
	for _ in range(_LOOKS):
		await asyncio.sleep(_LOOK_EVERY_SECONDS)
		now = await look(session)
		if now == view and now.blocks and not now.loading:
			return now
		view = now
	return view


def judge_page(view: PageView, domains: list[str]) -> tuple[PageOutcome, PageWhy | None, PageAnswer | None]:
	if not view.url.startswith(('http://', 'https://')):
		return 'failed', 'not_opened', None
	if not on_domains(view.url, domains) or forbidden_for_search(view.url):
		return 'failed', 'left_site', None
	stopped = in_the_way(view)
	if stopped is not None and stopped.kind in ('captcha_failed', 'blocked'):
		return stopped.kind, stopped.why, stopped  # type: ignore[return-value]
	if view.status >= 500:
		return 'failed', 'server_error', None
	if not any(text.strip() for text, _ in view.blocks):
		return 'failed', 'empty', None
	return 'read', None, None


async def read_page(req: PageRequest, settings: Settings) -> PageResult:
	"""Open the page once and say what it is. Never raises."""
	started = time.monotonic()
	started_at = int(time.time() * 1000)
	view = PageView()

	def result(outcome: PageOutcome, why: PageWhy | None = None, *, said: PageAnswer | None = None, shot: str | None = None, reason: str = '') -> PageResult:
		lines, truncated = page_lines(view) if outcome == 'read' else ([], False)
		return PageResult(
			outcome=outcome, why=why, lines=lines, textHash=text_hash(lines) if lines else None, truncated=truncated, screenshot=shot, seconds=round(time.monotonic() - started, 1), reason=reason,
			proof=PageProof(
				startUrl=req.url,
				finalUrl=view.url if view.url.startswith('http') else None,
				pageTitle=quote(view.title),
				startedAt=started_at,
				finishedAt=int(time.time() * 1000),
				answer=quote(said.text) if said else None,
				httpStatus=view.status or None,
				browser=settings.provider,
			),
		)

	if not on_domains(req.url, req.domains) or forbidden_for_search(req.url):
		return result('failed', 'bad_address')
	if settings.block_private and await asyncio.to_thread(resolves_privately, req.url):
		return result('failed', 'bad_address')

	workdir = Path(tempfile.mkdtemp(prefix='sepia-page-'))
	# Only the browser a search starts with: a site that turns that one away is not tried with another.
	provider = make_provider(settings, req.cloudCredentials)
	opened = False
	try:
		async with asyncio.timeout(req.timeoutSeconds):
			session = await provider.open(workdir, search_allowed_domains(req.domains), req.timeoutSeconds)
			await asyncio.wait_for(session.start(), timeout=60)
			await _block_file_chooser(session)
			opened = True
			try:
				await asyncio.wait_for(session.navigate_to(req.url), timeout=_OPEN_SECONDS)
			except Exception:
				log.info('a page did not finish loading; reading what is there')  # no traceback: it can carry the CDP address
			view = await _settled(session)
			outcome, why, said = judge_page(view, req.domains)
			# Another site's page, or an account page, is not ours to keep.
			shot = None if why in ('not_opened', 'left_site') else await _picture(session)
			if outcome == 'read':
				# The page may have moved on while its picture was taken: then the two are not of the same page.
				after = await look(session)
				if after.url != view.url:
					view = await _settled(session)
					outcome, why, said = judge_page(view, req.domains)
					shot = None if why in ('not_opened', 'left_site') else await _picture(session)
			return result(outcome, why, said=said, shot=shot)
	except TimeoutError:
		return result('failed', 'timed_out') if opened else result('failed', 'broke', reason='browser_error')
	except Exception as e:
		log.error('could not read a page: %s', redact(f'{type(e).__name__}: {e}', settings)[:200])
		return result('failed', 'broke', reason='browser_error')
	finally:
		await _close_provider(provider)
		shutil.rmtree(workdir, ignore_errors=True)


__all__ = ['judge_page', 'page_lines', 'read_page', 'text_hash']
