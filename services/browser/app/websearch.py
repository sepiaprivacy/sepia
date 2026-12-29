"""POST /web-search: one query on one search engine, and what the engine showed.

Plain code, no model. The results page is opened by its address and read; nothing is typed or clicked, and no result is
visited. A human check or a refusal ends it, with a picture: the caller lets that engine rest. The query and the results
hold people's names, so neither is ever logged."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import re
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .config import Settings, redact
from browser_use import BrowserSession

from .agent import _block_file_chooser, _close_provider
from .answer import PageView, _norm as _words, check_page, in_the_way, look, quote
from .check import _picture
from .domains import on_domains, search_allowed_domains
from .engines import ENGINES, Engine
from .guard import challenge_cleared
from .models import PageProof, WebResult, WebSearchOutcome, WebSearchRequest, WebSearchResult, WebSearchWhy
from .prefill import evaluate
from .providers import make_provider

log = logging.getLogger('sepia.browser.websearch')

_SERP_JS = (Path(__file__).parent / 'serp.js').read_text(encoding='utf-8')
_OPEN_SECONDS = 40
_LOOKS = 7
_LOOK_EVERY_SECONDS = 1.0
# Results that fit get their own picture and their real address. A page has about ten results.
_FITTING_MAX = 10
# After a few links Google puts a page of its own in between, which goes on by itself after about five seconds.
_RESOLVE_SECONDS = 20
# Startpage looks at the browser for some seconds before it shows results. That page goes by itself; nothing on it is touched.
_VERIFYING = re.compile(r'\b(?:verifying|checking|processing) your (?:request|search)\b', re.I)
_VERIFYING_SECONDS = 30
# A page that never opened was asked nothing. It gets one more try, after a pause.
_AGAIN_SECONDS = 3
# Kept free at the end, for the answer itself. Pictures and addresses of single results stop there.
_SPARE_SECONDS = 15


def serp_script(engine: str) -> str:
	return _SERP_JS.rstrip().replace('__ENGINE__', json.dumps(engine))


def fits_name(text: str, names: list[str]) -> bool:
	"""Every word of one of the names stands in the text, in any order ("Public, Jane")."""
	have = set(_words(text).split())
	return any(want and want <= have for want in (set(_words(n).split()) for n in names))


async def _serp(session: BrowserSession, engine: str) -> dict[str, Any]:
	raw = await evaluate(session, serp_script(engine))
	try:
		out = json.loads(raw) if isinstance(raw, str) else {}
	except ValueError:
		out = {}
	return out if isinstance(out, dict) else {}


def verifying(view: PageView, serp: dict[str, Any]) -> str:
	"""The engine's own words while it looks at the browser, or nothing. Never on a page with results or something to fill in."""
	if serp.get('results') or not view.short or view.widget:
		return ''
	return next((text.strip() for text in [view.title, *view.said] if _VERIFYING.search(text)), '')


async def _settled(session: BrowserSession, engine: str) -> tuple[PageView, dict[str, Any]]:
	"""The results page once two looks in a row show the same. A check that goes away by itself is waited for, untouched."""
	if await check_page(session):
		await challenge_cleared(session, present=check_page)
	before: list[str] | None = None
	view, serp = PageView(), {}
	until = time.monotonic() + _VERIFYING_SECONDS
	looks = 0
	while looks < _LOOKS:
		view, serp = await look(session), await _serp(session, engine)
		now = [r['url'] for r in serp.get('results') or []]
		if not view.loading and now == before and (now or serp.get('none') or serp.get('challenge')):
			break
		before = now
		# The looks are counted once that page is gone.
		if not (verifying(view, serp) and time.monotonic() < until):
			looks += 1
		await asyncio.sleep(_LOOK_EVERY_SECONDS)
	return view, serp


def judge(view: PageView, serp: dict[str, Any], engine: Engine) -> tuple[WebSearchOutcome, WebSearchWhy | None, str]:
	"""What the page is, why, and the words that say so."""
	if not view.url.startswith(('http://', 'https://')):
		return 'failed', 'not_opened', ''
	if serp.get('results') and on_domains(view.url, list(engine.domains)):
		return 'read', None, ''
	# Google's page for too many queries. With a box to tick it is a human check, whatever its words are.
	if urlparse(view.url).path.startswith('/sorry'):
		return ('captcha_failed', 'check_form', '') if view.widget or view.check_form or view.status != 429 else ('blocked', 'http_status', '')
	stopped = in_the_way(view)
	if stopped is not None and stopped.kind in ('captcha_failed', 'blocked'):
		return stopped.kind, stopped.why if stopped.why in ('check_form', 'page_title', 'http_status') else None, stopped.text  # type: ignore[return-value]
	if serp.get('challenge'):
		return 'captcha_failed', 'check_form', ''
	# DuckDuckGo's answer to a browser it takes for a program: its own page, without results, and 202.
	if view.status in (401, 403, 429, 451) or (engine.id == 'duckduckgo' and view.status == 202 and not serp.get('none')):
		return 'blocked', 'http_status', ''
	# A cookie wall or a sign-in page of the engine. Nobody agrees to anything here in the person's name.
	if not on_domains(view.url, list(engine.domains)) or (urlparse(view.url).hostname or '').startswith('consent.'):
		return 'failed', 'consent_page', ''
	if serp.get('none'):
		return 'none', None, str(serp['none'])
	return 'failed', 'no_answer', verifying(view, serp)


async def destination(session: BrowserSession, link: str, engine: Engine, seconds: float = _RESOLVE_SECONDS) -> str | None:
	"""Where the engine's own redirect link leads. The first request that leaves the engine is stopped before it is sent,
	so the site itself is never visited."""
	if not on_domains(link, list(engine.domains)):
		return None
	cdp = (await session.get_or_create_cdp_session()).cdp_client
	target = (await cdp.send.Target.createTarget(params={'url': 'about:blank', 'background': True}))['targetId']
	found: asyncio.Future[str] = asyncio.get_running_loop().create_future()
	handlers = getattr(getattr(cdp, '_event_registry', None), '_handlers', {})
	earlier = handlers.get('Fetch.requestPaused')
	busy: set[asyncio.Task[Any]] = set()
	try:
		sid = (await cdp.send.Target.attachToTarget(params={'targetId': target, 'flatten': True}))['sessionId']

		async def answer(event: Any) -> None:
			url = event['request']['url']
			leaves = url.startswith(('http://', 'https://')) and not on_domains(url, list(engine.domains))
			if leaves:
				await cdp.send.Fetch.failRequest(params={'requestId': event['requestId'], 'errorReason': 'Aborted'}, session_id=sid)
				if not found.done():
					found.set_result(url)
			else:
				await cdp.send.Fetch.continueRequest(params={'requestId': event['requestId']}, session_id=sid)

		def paused(event: Any, session_id: str | None = None) -> Any:
			if session_id != sid:
				return earlier(event, session_id) if earlier else None
			task = asyncio.ensure_future(answer(event))
			busy.add(task)
			task.add_done_callback(lambda t: (busy.discard(t), t.cancelled() or t.exception()))
			return None

		cdp.register.Fetch.requestPaused(paused)
		await cdp.send.Fetch.enable(params={'patterns': [{'urlPattern': '*'}]}, session_id=sid)
		# Answered only when the navigation is over, and an aborted one may never say so: the paused request decides.
		going = asyncio.ensure_future(cdp.send.Page.navigate(params={'url': link}, session_id=sid))
		going.add_done_callback(lambda t: t.cancelled() or t.exception())
		done, _ = await asyncio.wait({found}, timeout=seconds)
		return found.result() if done else None
	except Exception:
		log.warning('could not follow an engine link')  # no traceback: the address holds a name
		return None
	finally:
		if earlier:
			cdp.register.Fetch.requestPaused(earlier)
		try:
			await cdp.send.Target.closeTarget(params={'targetId': target})
		except Exception:
			pass


async def _clip(session: BrowserSession, box: Any) -> str | None:
	"""A picture of one result alone, so that the others on the page need not be kept."""
	if not isinstance(box, dict):
		return None
	try:
		cdp = await session.get_or_create_cdp_session()
		clip = {k: float(box[k]) for k in ('x', 'y', 'width', 'height')} | {'scale': 1}
		shot = await asyncio.wait_for(cdp.cdp_client.send.Page.captureScreenshot(params={'format': 'png', 'clip': clip, 'captureBeyondViewport': True}, session_id=cdp.session_id), timeout=10)  # type: ignore[typeddict-item]
		return shot['data'] if base64.b64decode(shot['data'][:12]).startswith(b'\x89PNG') else None
	except Exception:
		log.warning('could not take the picture of a result')
		return None


def result_text(results: list[WebResult]) -> str:
	return '\n'.join(f'{r.title}\n{r.url or ""}\n{r.snippet}' for r in results)


def _safe(text: Any, limit: int) -> str:
	return ' '.join(str(text or '').replace('\x00', ' ').encode('utf-8', 'ignore').decode('utf-8').split())[:limit]


async def web_search(req: WebSearchRequest, settings: Settings) -> WebSearchResult:
	"""Ask one engine once and say what it showed. Never raises."""
	engine = ENGINES[req.engine]
	url = engine.url(req.query)
	started, started_at = time.monotonic(), int(time.time() * 1000)
	view = PageView()

	def left() -> float:
		return started + req.timeoutSeconds - time.monotonic()

	def result(outcome: WebSearchOutcome, why: WebSearchWhy | None = None, *, results: list[WebResult] | None = None, said: str = '', shot: str | None = None, reason: str = '') -> WebSearchResult:
		rows = results or []
		return WebSearchResult(
			outcome=outcome, why=why, engine=req.engine, results=rows, screenshot=shot, reason=reason, seconds=round(time.monotonic() - started, 1),
			textHash=hashlib.sha256(result_text(rows).encode()).hexdigest() if rows else None,
			proof=PageProof(startUrl=url, finalUrl=view.url if view.url.startswith('http') else None, pageTitle=quote(view.title), startedAt=started_at, finishedAt=int(time.time() * 1000), answer=quote(said) if said else None, httpStatus=view.status or None, browser=settings.provider),
		)

	workdir = Path(tempfile.mkdtemp(prefix='sepia-web-'))
	# The one browser searches start with. An engine that turns it away is not asked again with another.
	provider = make_provider(settings, req.cloudCredentials)
	opened = False
	try:
		async with asyncio.timeout(req.timeoutSeconds):
			session = await provider.open(workdir, search_allowed_domains(list(engine.domains)), req.timeoutSeconds)
			await asyncio.wait_for(session.start(), timeout=60)
			await _block_file_chooser(session)
			opened = True
			for again in (False, True):
				try:
					await asyncio.wait_for(session.navigate_to(url), timeout=_OPEN_SECONDS)
				except Exception:
					log.info('a results page did not finish loading; reading what is there')
				view, serp = await _settled(session, req.engine)
				outcome, why, said = judge(view, serp, engine)
				if again or why != 'not_opened' or left() < _OPEN_SECONDS:
					break
				await asyncio.sleep(_AGAIN_SECONDS)
			shot = await _picture(session)
			rows: list[WebResult] = []
			fitting = 0
			for r in (serp.get('results') or [])[: req.maxResults] if outcome == 'read' else []:
				title, snippet = _safe(r.get('title'), 300), _safe(r.get('snippet'), 600)
				quality = r.get('quality') or 'exact'
				address: str | None = _safe(r.get('url'), 2000) if quality in ('exact', 'display') else None
				fits = fits_name(f'{title} {snippet}', req.names) and fitting < _FITTING_MAX
				picture = None
				# A slow page must not cost the results that were read: what is left of the time decides.
				if fits and left() > _SPARE_SECONDS:
					fitting += 1
					picture = await _clip(session, r.get('box'))
					if quality != 'exact' and r.get('link'):
						real = await destination(session, str(r['link']), engine, min(_RESOLVE_SECONDS, max(1, left() - _SPARE_SECONDS)))
						if real:
							address, quality = _safe(real, 2000), 'resolved'
				host = urlparse(_safe(r.get('url'), 2000)).hostname if quality != 'opaque' else None
				rows.append(WebResult(rank=len(rows) + 1, title=title, url=address, host=(urlparse(address).hostname if address else host) or None, snippet=snippet, quality=quality, fits=fits, screenshot=picture))
			return result(outcome, why, results=rows, said=said, shot=shot)
	except TimeoutError:
		return result('failed', 'timed_out') if opened else result('failed', 'broke', reason='browser_error')
	except Exception as e:
		log.error('web search failed: %s', redact(type(e).__name__, settings))
		return result('failed', 'broke', reason='browser_error')
	finally:
		await _close_provider(provider)
		shutil.rmtree(workdir, ignore_errors=True)


__all__ = ['destination', 'fits_name', 'judge', 'result_text', 'serp_script', 'verifying', 'web_search']
