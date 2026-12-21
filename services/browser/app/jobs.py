"""Concurrency limit with a bounded queue in front of `run_fill`."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable

from .models import FillRequest, FillResult

log = logging.getLogger('brokerhub.browser.jobs')

Runner = Callable[[FillRequest], Awaitable[FillResult]]

# On top of the job's own timeout: browser start-up, evidence and teardown. After this the job is abandoned.
HARD_CAP_GRACE = 60


class QueueFull(Exception):
	pass


class JobQueue:
	"""At most `concurrency` jobs run at once; up to `queue_max` more wait in FIFO order; beyond that, QueueFull."""

	def __init__(self, runner: Runner, concurrency: int, queue_max: int):
		self._runner = runner
		self._sem = asyncio.Semaphore(concurrency)
		self.concurrency = concurrency
		self.queue_max = queue_max
		self.running = 0
		self.waiting = 0
		self.completed = 0

	async def submit(self, req: FillRequest) -> FillResult:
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
			return await asyncio.wait_for(self._runner(req), timeout=req.timeoutSeconds + HARD_CAP_GRACE)
		except TimeoutError:
			log.error('job exceeded hard cap: %s', req.url)
			return FillResult(
				outcome='failed',
				finalUrl=None,
				screenshot=None,
				notes=f'Job abandoned after {req.timeoutSeconds + HARD_CAP_GRACE}s.',
				steps=0,
				model=req.model or '',
				seconds=round(time.monotonic() - started, 1),
			)
		finally:
			self.running -= 1
			self.completed += 1
			self._sem.release()
