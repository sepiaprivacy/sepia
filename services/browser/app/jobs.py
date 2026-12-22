"""Concurrency limit with a bounded queue in front of `run_fill` and `run_search`: both kinds of job share one queue,
so a burst of scans can never run more Chromiums than BROWSER_CONCURRENCY."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import TypeVar
from urllib.parse import urlparse

from .config import DEFAULT_PERSON_WAIT_SECONDS
from .models import FillRequest, FillResult, SearchRequest, SearchResult
from .waits import start_person_wait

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

	def __init__(
		self,
		runner: Runner,
		concurrency: int,
		queue_max: int,
		search_runner: SearchRunner | None = None,
		person_wait_seconds: int = DEFAULT_PERSON_WAIT_SECONDS,
	):
		self._runner = runner
		self._search_runner = search_runner
		self._person_wait_seconds = max(0, int(person_wait_seconds))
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
		# Time a person spends passing a human check (`own` mode) does not count against the hard cap, and neither does
		# it count twice: each wait is recorded once, capped at BROWSER_PERSON_WAIT_SECONDS.
		tracker = start_person_wait(self._person_wait_seconds)
		task = asyncio.ensure_future(job())
		try:
			while True:
				# Active time is everything except the time a person spent on a human check. A task that finished only
				# after working past the cap is abandoned (as wait_for used to do); one that finished while a person was
				# waiting is not.
				active = time.monotonic() - started - tracker.waited
				if task.done():
					if active > timeout + HARD_CAP_GRACE:
						raise TimeoutError
					return task.result()
				if tracker.waiting:
					await asyncio.sleep(0.1)
					continue
				remaining = timeout + HARD_CAP_GRACE - active
				if remaining <= 0:
					raise TimeoutError
				done, _ = await asyncio.wait({task}, timeout=remaining)
		except TimeoutError:
			log.error('job exceeded hard cap: %s', label)
			return abandoned(round(time.monotonic() - started, 1))
		finally:
			if not task.done():
				task.cancel()
				try:
					await task
				except (asyncio.CancelledError, Exception):
					pass
			self.running -= 1
			self.completed += 1
			self._sem.release()
