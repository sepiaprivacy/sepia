"""Concurrency limit with a bounded queue in front of `run_fill` and `run_search`: both kinds of job share one queue,
so a burst of scans can never run more Chromiums than BROWSER_CONCURRENCY."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import TypeVar
from urllib.parse import urlparse

from .models import FillRequest, FillResult, SearchRequest, SearchResult

log = logging.getLogger('sepia.browser.jobs')

Runner = Callable[[FillRequest], Awaitable[FillResult]]
SearchRunner = Callable[[SearchRequest], Awaitable[SearchResult]]

# On top of the job's own timeout: browser start-up, evidence and teardown. After this the job is abandoned.
HARD_CAP_GRACE = 60

T = TypeVar('T')


class QueueFull(Exception):
	pass


class JobQueue:
	"""At most `concurrency` jobs run at once; up to `queue_max` more wait in FIFO order; beyond that, QueueFull."""

	def __init__(self, runner: Runner, concurrency: int, queue_max: int, search_runner: SearchRunner | None = None):
		self._runner = runner
		self._search_runner = search_runner
		self._sem = asyncio.Semaphore(concurrency)
		self.concurrency = concurrency
		self.queue_max = queue_max
		self.running = 0
		self.waiting = 0
		self.completed = 0

	async def submit(self, req: FillRequest) -> FillResult:
		def abandoned(seconds: float) -> FillResult:
			return FillResult(outcome='failed', finalUrl=None, screenshot=None, notes=f'Job abandoned after {req.timeoutSeconds + HARD_CAP_GRACE}s.', steps=0, model=req.model or '', seconds=seconds)

		return await self._run(lambda: self._runner(req), req.timeoutSeconds, req.url, abandoned)

	async def submit_search(self, req: SearchRequest) -> SearchResult:
		if self._search_runner is None:
			raise RuntimeError('no search runner')
		runner = self._search_runner

		def abandoned(seconds: float) -> SearchResult:
			return SearchResult(outcome='failed', candidates=[], finalUrl=None, screenshot=None, notes=f'Job abandoned after {req.timeoutSeconds + HARD_CAP_GRACE}s.', steps=0, model=req.model or '', seconds=seconds)

		# Search URLs carry the person's name: log the host only.
		return await self._run(lambda: runner(req), req.timeoutSeconds, urlparse(req.url).hostname or '?', abandoned)

	async def _run(self, job: Callable[[], Awaitable[T]], timeout: int, label: str, abandoned: Callable[[float], T]) -> T:
		if self.running >= self.concurrency and self.waiting >= self.queue_max:
			raise QueueFull()
		self.waiting += 1
		try:
			await self._sem.acquire()
		finally:
			self.waiting -= 1
		self.running += 1
		started = time.monotonic()
		try:
			return await asyncio.wait_for(job(), timeout=timeout + HARD_CAP_GRACE)
		except TimeoutError:
			log.error('job exceeded hard cap: %s', label)
			return abandoned(round(time.monotonic() - started, 1))
		finally:
			self.running -= 1
			self.completed += 1
			self._sem.release()
