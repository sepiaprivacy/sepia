"""HTTP API: GET /health, POST /fill. Run with `uv run uvicorn app.main:app --port 8790`."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .config import Settings
from .jobs import JobQueue, QueueFull, Runner
from .models import FillRequest, FillResult

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s %(message)s')
log = logging.getLogger('brokerhub.browser')


def create_app(settings: Settings | None = None, runner: Runner | None = None) -> FastAPI:
	settings = settings or Settings.from_env()

	if runner is None:
		from .agent import run_fill  # imports browser_use; kept lazy so tests with a fake runner stay light

		async def runner(req: FillRequest) -> FillResult:
			return await run_fill(req, settings)

	queue = JobQueue(runner, settings.concurrency, settings.queue_max)

	@asynccontextmanager
	async def lifespan(_: FastAPI):
		log.info(
			'browser service ready: model=%s headless=%s concurrency=%d queue_max=%d key=%s',
			settings.model,
			settings.headless,
			settings.concurrency,
			settings.queue_max,
			'set' if settings.openrouter_api_key else 'MISSING',
		)
		yield

	app = FastAPI(title='Broker Hub browser service', version='0.1.0', lifespan=lifespan)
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
			'modelKey': bool(settings.openrouter_api_key),
			'running': queue.running,
			'waiting': queue.waiting,
			'concurrency': queue.concurrency,
		}

	@app.post('/fill', response_model=FillResult)
	async def fill(req: FillRequest) -> FillResult:
		log.info('fill %s (timeout %ss, model %s)', req.url, req.timeoutSeconds, req.model or settings.model)
		try:
			res = await queue.submit(req)
		except QueueFull:
			raise HTTPException(status_code=503, detail='queue full', headers={'Retry-After': '60'})
		log.info('fill %s -> %s in %.1fs, %d steps', req.url, res.outcome, res.seconds, res.steps)
		return res

	return app


app = create_app()
