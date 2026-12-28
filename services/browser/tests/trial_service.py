"""The real browser service, on invented sites only (docs/investigator.md): `python -m tests.trial_service`.

It is the service as it runs, with three differences: its Chromium sends every host name to the invented sites on this
computer, so no real site or engine can be reached whatever a page or a model asks for; it waits less long for a page to settle; and `/trial/...` lets the trial
load a case, move the sites' clock and read what happened. Prints one line of JSON with its port when it is ready."""

from __future__ import annotations

import asyncio
import json
import os
import signal
import socket
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import uvicorn
from fastapi import Body, FastAPI, Request

from app import agent, answer, guard, pages, prefill, providers, results, websearch
from app.config import Settings
from app.main import create_app

from .trial_sites import DAY, World, start_trial_sites


def keep_inside(port: int) -> None:
	"""Every name leads to the invented sites. Set on the browser itself, below anything the service or a page can change."""
	real = providers._profile_kwargs

	def closed(*args: Any, **kwargs: Any) -> dict[str, Any]:
		return {**real(*args, **kwargs), 'args': [f'--host-resolver-rules=MAP * 127.0.0.1:{port}', '--ignore-certificate-errors', '--disable-background-networking', '--disable-component-update', '--no-proxy-server']}

	providers._profile_kwargs = closed


def hurry() -> None:
	"""Shorter patience, nothing else: the invented sites answer at once, and nobody needs to be spared a second visit."""
	agent.LISTING_PAUSE_SECONDS = 0.1
	results._WAIT_SECONDS, prefill._NO_FORM_SECONDS = 2.0, 1.0
	for module in (answer, pages, websearch):
		module._LOOK_EVERY_SECONDS = 0.3
	guard.challenge_cleared.__defaults__ = (1.5, None)


def through_the_gate() -> None:
	"""With a real model the requests to OpenRouter go through the trial's gate, which holds the key and counts the money (apps/api/trial/real.ts)."""
	if gate := os.getenv('TRIAL_GATE'):
		agent.OPENROUTER_BASE_URL = f'{gate}/api/v1'


def watch_visits(app: FastAPI, w: World) -> None:
	"""Writes down when two jobs are on one site at the same time. The API must never let that happen."""
	busy: dict[str, int] = {}

	@app.middleware('http')
	async def one_at_a_time(request: Request, call_next: Any) -> Any:
		if request.method != 'POST' or request.url.path not in ('/search', '/page', '/fill', '/web-search'):
			return await call_next(request)
		body = json.loads(await request.body())
		host = body.get('engine') or (urlparse(body.get('url') or '').hostname or '').removeprefix('www.')
		busy[host] = busy.get(host, 0) + 1
		if busy[host] > 1:
			w.note('overlap', site=host, path=request.url.path)
		try:
			return await call_next(request)
		finally:
			busy[host] -= 1


def add_controls(app: FastAPI, w: World) -> None:
	@app.post('/trial/load')
	def load(case: dict[str, Any] = Body(...)) -> dict[str, bool]:
		w.load(case)
		return {'ok': True}

	@app.post('/trial/pass')
	def let_days_pass(body: dict[str, Any] = Body(...)) -> dict[str, int]:
		w.shift += int(float(body['days']) * DAY)
		return {'now': w.now()}

	@app.post('/trial/person')
	def person(body: dict[str, Any] = Body(...)) -> dict[str, bool]:
		"""The person, in their own browser, sends a site's form, or their letter's company takes everything of theirs down."""
		with w.lock:
			if body.get('url'):
				return {'ok': w.request_removal(body['site'], body['url'], 'person') is not None}
			if not w.sites[body['site']].get('letters'):
				return {'ok': False}
			for r in w.records.values():
				if r['site'] == body['site'] and r.get('mine'):
					w.remove(r, w.sites[body['site']].get('days', 1))
			return {'ok': True}

	@app.post('/trial/mail')
	def mail() -> list[dict[str, Any]]:
		with w.lock:
			out, w.outbox = w.outbox, []
			return out

	@app.get('/trial/state')
	def state() -> dict[str, Any]:
		with w.lock:
			return {'now': w.now(), 'events': w.events, 'records': [{**r, 'up': w.up(r), 'url': w.address(r)} for r in w.records.values()]}


def end_with_the_trial() -> None:
	"""The trial holds the other end of our input. When it ends, however it ends, so do we, browsers included."""
	sys.stdin.read()
	os.kill(os.getpid(), signal.SIGTERM)


async def main() -> None:
	if (os.getenv('BROWSER_PROVIDER') or 'local') != 'local':
		sys.exit('the trial runs only in the local browser')
	with tempfile.TemporaryDirectory(prefix='sepia-trial-') as tmp:
		w = start_trial_sites(Path(tmp))
		keep_inside(w.port)
		hurry()
		through_the_gate()
		app = create_app(Settings.from_env())
		watch_visits(app, w)
		add_controls(app, w)
		sock = socket.socket()
		sock.bind(('127.0.0.1', 0))
		server = uvicorn.Server(uvicorn.Config(app, log_level='warning', access_log=False))
		print(json.dumps({'port': sock.getsockname()[1], 'sites': w.port}), flush=True)
		threading.Thread(target=end_with_the_trial, daemon=True).start()
		await server.serve(sockets=[sock])


if __name__ == '__main__':
	asyncio.run(main())
