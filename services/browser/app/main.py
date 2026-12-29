"""HTTP API: GET /health, POST /fill, GET /fill/{jobKey}, POST /search, POST /page, POST /web-search, POST /check. Run with `uv run uvicorn app.main:app --port 8790`."""

from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import DEFAULT_ALLOWED_HOSTS, Settings
from .jobs import JobQueue, QueueFull, Runner, SearchRunner
from .models import CheckRequest, CheckResult, FillRequest, FillResult, PageRequest, PageResult, SearchRequest, SearchResult, WebSearchRequest, WebSearchResult

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s %(message)s')
log = logging.getLogger('sepia.browser')
# Browser Use sets its own level only where nobody has set up logging before it, and the line above has. At INFO it writes the whole task and
# every typed value: the person's name and home. The client below it writes the signed address of the cloud browser. So their level is set here.
for _name in ('browser_use', 'bubus', 'cdp_use'):
	logging.getLogger(_name).setLevel({'debug': logging.DEBUG, 'info': logging.INFO}.get(os.environ.get('BROWSER_USE_LOGGING_LEVEL', '').strip().lower(), logging.WARNING))


def create_app(settings: Settings | None = None, runner: Runner | None = None, search_runner: SearchRunner | None = None) -> FastAPI:
	settings = settings or Settings.from_env()

	if runner is None:
		from .agent import run_fill  # imports browser_use; kept lazy so tests with a fake runner stay light

		async def runner(req: FillRequest) -> FillResult:
			return await run_fill(req, settings)

	if search_runner is None:

		async def search_runner(req: SearchRequest) -> SearchResult:
			from .agent import run_search

			return await run_search(req, settings)

	queue = JobQueue(runner, settings.concurrency, settings.queue_max, search_runner, settings.person_wait_seconds, settings.queue_wait_seconds)

	@asynccontextmanager
	async def lifespan(_: FastAPI):
		log.info(
			'browser service ready: model=%s headless=%s concurrency=%d queue_max=%d key=%s',
			settings.model,
			settings.headless,
			settings.concurrency,
			settings.queue_max,
			'custom endpoint' if settings.model_base_url else 'set' if settings.openrouter_api_key else 'MISSING',
		)
		yield

	app = FastAPI(title='Sepia browser service', version='0.1.0', lifespan=lifespan)
	# Only callers that address the service by a name we know. The port is published on 127.0.0.1, where the
	# person's everyday browser can reach it, and a page that rebinds its own domain to 127.0.0.1 could otherwise
	# post jobs here. Such a request carries the page's domain as Host and gets 400.
	app.add_middleware(TrustedHostMiddleware, allowed_hosts=[*DEFAULT_ALLOWED_HOSTS, *settings.allowed_hosts], www_redirect=False)
	app.state.queue = queue
	app.state.settings = settings

	@app.exception_handler(RequestValidationError)
	async def _invalid(_: Request, exc: RequestValidationError) -> JSONResponse:
		details = [{'loc': list(e.get('loc', ())), 'msg': str(e.get('msg', ''))} for e in exc.errors()]
		return JSONResponse(status_code=400, content={'error': 'invalid_request', 'details': details})

	@app.get('/health')
	async def health() -> dict:
		return {
			'ok': True,
			'model': settings.model,
			'modelKey': settings.model_problem(settings.model) is None,
			'running': queue.running,
			'waiting': queue.waiting,
			'concurrency': queue.concurrency,
			# Searches, single pages and site checks that may run at once: one browser is kept free for removal.
			'searchConcurrency': queue.look_max,
		}

	@app.post('/fill', response_model=FillResult)
	async def fill(req: FillRequest) -> FillResult:
		# A form address can hold a one-time token or an email address (confirmation links): log the host only.
		host = urlparse(req.url).hostname or '?'
		log.info('fill %s (%s, timeout %ss, model %s)', host, req.kind, req.timeoutSeconds, req.model or settings.model)
		try:
			res = await queue.submit(req)
		except QueueFull:
			raise HTTPException(status_code=503, detail='queue full', headers={'Retry-After': '60'})
		log.info('fill %s -> %s (%s) in %.1fs, %d steps, $%s', host, res.outcome, res.reason or '-', res.seconds, res.steps, res.costUsd if res.costUsd is not None else '?')
		return res

	@app.get('/fill/{job_key}', response_model=None)
	async def fill_result(job_key: str) -> FillResult | JSONResponse:
		"""The result of a form job sent with this `jobKey`, for a caller whose connection dropped while it ran."""
		found = queue.lookup(job_key)
		if found is None:
			raise HTTPException(status_code=404, detail='unknown job')
		if found == 'running':
			return JSONResponse(status_code=202, content={'status': 'running'})
		return found

	@app.post('/search', response_model=SearchResult)
	async def search(req: SearchRequest) -> SearchResult:
		# The search URL holds the person's name: log the host only, never the URL or the inputs.
		host = urlparse(req.url).hostname or '?'
		log.info('search %s (timeout %ss, model %s)', host, req.timeoutSeconds, req.model or settings.model)
		try:
			res = await queue.submit_search(req)
		except QueueFull:
			raise HTTPException(status_code=503, detail='queue full', headers={'Retry-After': '60'})
		log.info('search %s -> %s, %d candidates in %.1fs, %d steps', host, res.outcome, len(res.candidates), res.seconds, res.steps)
		return res

	@app.post('/page', response_model=PageResult)
	async def page(req: PageRequest) -> PageResult:
		"""One listing's own page: its text line by line, its picture and the proof (app/pages.py)."""
		from .pages import read_page

		host = urlparse(req.url).hostname or '?'
		try:
			res = await queue.submit_page(req, lambda r: read_page(r, settings))
		except QueueFull:
			raise HTTPException(status_code=503, detail='queue full', headers={'Retry-After': '60'})
		log.info('page %s -> %s (%s) in %.1fs', host, res.outcome, res.why or '-', res.seconds)
		return res

	@app.post('/web-search', response_model=WebSearchResult)
	async def web(req: WebSearchRequest) -> WebSearchResult:
		"""One query on one search engine, read as it is shown (app/websearch.py)."""
		from .websearch import web_search

		try:
			res = await queue.submit_web_search(req, lambda r: web_search(r, settings))
		except QueueFull:
			raise HTTPException(status_code=503, detail='queue full', headers={'Retry-After': '60'})
		# The query holds the person's name: log the engine and the counts only.
		log.info('web search %s -> %s (%s), %d results, %d fit, in %.1fs', req.engine, res.outcome, res.why or '-', len(res.results), sum(r.fits for r in res.results), res.seconds)
		return res

	@app.post('/check', response_model=CheckResult)
	async def check(req: CheckRequest) -> CheckResult:
		"""Is a site's own public search page open and readable? Looks only (app/check.py)."""
		from .check import run_check

		host = urlparse(req.url).hostname or '?'
		try:
			res = await queue.submit_check(req, lambda r: run_check(r, settings))
		except QueueFull:
			raise HTTPException(status_code=503, detail='queue full', headers={'Retry-After': '60'})
		log.info('check %s -> %s (%s) in %.1fs', host, res.result, res.reason or '-', res.seconds)
		return res

	return app


app = create_app()
