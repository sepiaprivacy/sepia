"""Concurrency limit with a bounded line in front of `run_fill`, `run_search` and `read_page`: all jobs share the same
browsers, so a burst of scans can never run more Chromiums than BROWSER_CONCURRENCY.

Removal (`/fill`) comes first. Everything that only looks (searches, single pages, site checks) leaves one browser free
for it, so an opt-out starts while a first scan is running. With one browser in all there is none to set aside: then the
next free one goes to a waiting form before any waiting search.

A form job with a `jobKey` runs once per key. It runs in its own task, so a caller that hangs up does not stop it and
does not lose it: a second `POST /fill` with the same key joins the running job, and `GET /fill/{jobKey}` returns the
stored result. A job that cannot get a browser within BROWSER_QUEUE_WAIT_SECONDS is turned away unstarted (503), so
time in the queue never eats the caller's patience for a job that is in fact running. A form can ask for less
(`startWithinSeconds`): whether it may go out was asked right before, and that answer must not grow old in the queue."""

from __future__ import annotations

import asyncio
import logging
import time
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal, TypeVar
from urllib.parse import urlparse

from .config import DEFAULT_PERSON_WAIT_SECONDS
from .models import CheckRequest, CheckResult, FillRequest, FillResult, PageRequest, PageResult, SearchRequest, SearchResult, WebSearchRequest, WebSearchResult
from .waits import start_person_wait

log = logging.getLogger('sepia.browser.jobs')

Runner = Callable[[FillRequest], Awaitable[FillResult]]
SearchRunner = Callable[[SearchRequest], Awaitable[SearchResult]]

# On top of the job's own timeout: browser start-up, evidence and teardown. After this the job is abandoned.
HARD_CAP_GRACE = 60
# How long a finished keyed job's result is kept for pickup, and how many are kept. A caller that lost its connection
# asks again within minutes; each result holds a screenshot, and this container's memory belongs to Chromium.
RESULT_TTL_SECONDS = 30 * 60
RESULTS_MAX = 16

T = TypeVar('T')


class QueueFull(Exception):
	pass


@dataclass
class _Keyed:
	task: asyncio.Future
	done_at: float | None = None


class JobQueue:
	"""At most `concurrency` jobs run at once, at most `look_max` of them jobs that only look. Up to `queue_max` more of
	each kind wait in FIFO order; beyond that, QueueFull."""

	def __init__(
		self,
		runner: Runner,
		concurrency: int,
		queue_max: int,
		search_runner: SearchRunner | None = None,
		person_wait_seconds: int = DEFAULT_PERSON_WAIT_SECONDS,
		queue_wait_seconds: float | None = None,
	):
		self._runner = runner
		self._search_runner = search_runner
		self._person_wait_seconds = max(0, int(person_wait_seconds))
		# None: wait for a browser as long as it takes (tests). The service passes BROWSER_QUEUE_WAIT_SECONDS.
		self._queue_wait_seconds = queue_wait_seconds
		self._keyed: dict[str, _Keyed] = {}
		self._forms: deque[asyncio.Future[None]] = deque()
		self._looks: deque[asyncio.Future[None]] = deque()
		self.concurrency = concurrency
		self.look_max = max(1, concurrency - 1)
		self.queue_max = queue_max
		self.running = 0
		self.looking = 0
		self.completed = 0

	@property
	def waiting(self) -> int:
		return len(self._forms) + len(self._looks)

	def _hand_out(self) -> None:
		"""Give free browsers to those who wait: forms first, and never the last browser to a job that only looks."""
		while self._forms and self.running < self.concurrency:
			self.running += 1
			self._forms.popleft().set_result(None)
		while self._looks and self.running < self.concurrency and self.looking < self.look_max:
			self.running += 1
			self.looking += 1
			self._looks.popleft().set_result(None)

	def _give_back(self, look: bool) -> None:
		self.running -= 1
		if look:
			self.looking -= 1
		self._hand_out()

	async def _take_browser(self, look: bool, within: float | None = None) -> None:
		"""Wait for a browser. QueueFull when the line is full or none came free in time: nothing was started."""
		line = self._looks if look else self._forms
		free = self.running < self.concurrency and not (look and self.looking >= self.look_max)
		if not free and len(line) >= self.queue_max:
			raise QueueFull()
		turn: asyncio.Future[None] = asyncio.get_running_loop().create_future()
		line.append(turn)
		self._hand_out()
		try:
			waits = [s for s in (self._queue_wait_seconds, within) if s is not None]
			await asyncio.wait({turn}, timeout=min(waits) if waits else None)
		except asyncio.CancelledError:
			# The caller hung up while waiting. A browser handed over at that very moment goes to the next one.
			if turn.done():
				self._give_back(look)
			else:
				line.remove(turn)
			raise
		if not turn.done():
			line.remove(turn)
			raise QueueFull()

	async def submit(self, req: FillRequest) -> FillResult:
		"""Run a form job, once per `jobKey`: a repeat of a key joins the job or gets its stored result."""
		if req.jobKey is None:
			return await self._fill(req)
		self._forget_old()
		entry = self._keyed.get(req.jobKey)
		if entry is None:
			entry = self._keyed[req.jobKey] = _Keyed(task=asyncio.ensure_future(self._fill(req)))
			entry.task.add_done_callback(lambda _t, e=entry: setattr(e, 'done_at', time.monotonic()))
		try:
			# Shielded: this caller going away must not cancel a form that may be about to press submit.
			return await asyncio.shield(entry.task)
		except QueueFull:
			# Never started, so the same key may be tried again later.
			if self._keyed.get(req.jobKey) is entry:
				del self._keyed[req.jobKey]
			raise

	def lookup(self, job_key: str) -> FillResult | Literal['running'] | None:
		"""The stored result of a keyed job, 'running' while it is queued or running, None when the key is unknown."""
		self._forget_old()
		entry = self._keyed.get(job_key)
		if entry is None:
			return None
		if not entry.task.done():
			return 'running'
		if entry.task.cancelled() or entry.task.exception() is not None:
			return None
		return entry.task.result()

	def _forget_old(self) -> None:
		now = time.monotonic()
		for key, e in list(self._keyed.items()):
			if e.done_at is not None and now - e.done_at > RESULT_TTL_SECONDS:
				del self._keyed[key]
		done = sorted((e.done_at, key) for key, e in self._keyed.items() if e.done_at is not None)
		for _, key in done[: max(0, len(done) - RESULTS_MAX)]:
			del self._keyed[key]

	async def _fill(self, req: FillRequest) -> FillResult:
		def abandoned(seconds: float, pressed: bool) -> FillResult:
			# A job cut off after a button press may have sent the form: unconfirmed, so it is not sent again at once.
			return FillResult(
				outcome='unconfirmed' if pressed else 'unavailable', finalUrl=None, screenshot=None, kind=req.kind, submitPressed=pressed, reason='abandoned',
				notes=f'Job abandoned after {req.timeoutSeconds + HARD_CAP_GRACE}s.', steps=0, model=req.model or '', seconds=seconds,
			)

		# Form addresses can carry one-time tokens (confirmation links): log the host only.
		return await self._run(lambda: self._runner(req), req.timeoutSeconds, urlparse(req.url).hostname or '?', abandoned, look=False, within=req.startWithinSeconds)

	async def submit_search(self, req: SearchRequest) -> SearchResult:
		if self._search_runner is None:
			raise RuntimeError('no search runner')
		runner = self._search_runner

		def abandoned(seconds: float, _pressed: bool) -> SearchResult:
			# No proof: nobody read the page, and which browser had it last is not known here.
			return SearchResult(outcome='failed', candidates=[], finalUrl=None, screenshot=None, notes=f'Job abandoned after {req.timeoutSeconds + HARD_CAP_GRACE}s.', steps=0, model=req.model or '', seconds=seconds, why='cut_off')

		# Search URLs carry the person's name: log the host only.
		return await self._run(lambda: runner(req), req.timeoutSeconds, urlparse(req.url).hostname or '?', abandoned)

	async def submit_page(self, req: PageRequest, runner: Callable[[PageRequest], Awaitable[PageResult]]) -> PageResult:
		def abandoned(seconds: float, _pressed: bool) -> PageResult:
			return PageResult(outcome='failed', why='cut_off', reason='browser_error', seconds=seconds)

		# Listing addresses carry the person's name: log the host only.
		return await self._run(lambda: runner(req), req.timeoutSeconds, urlparse(req.url).hostname or '?', abandoned)

	async def submit_web_search(self, req: WebSearchRequest, runner: Callable[[WebSearchRequest], Awaitable[WebSearchResult]]) -> WebSearchResult:
		def abandoned(seconds: float, _pressed: bool) -> WebSearchResult:
			return WebSearchResult(outcome='failed', why='cut_off', engine=req.engine, reason='browser_error', seconds=seconds)

		return await self._run(lambda: runner(req), req.timeoutSeconds, req.engine, abandoned)

	async def submit_check(self, req: CheckRequest, runner: Callable[[CheckRequest], Awaitable[CheckResult]]) -> CheckResult:
		"""Our own look at a site gives way to every job done for a customer: it never waits in the queue, where it would take the
		next free browser ahead of them. Turned away, it stays due and is asked for again later."""
		if self.running or self.waiting:
			raise QueueFull()

		def abandoned(seconds: float, _pressed: bool) -> CheckResult:
			return CheckResult(result='our_error', reason='abandoned', seconds=seconds)

		return await self._run(lambda: runner(req), req.timeoutSeconds, urlparse(req.url).hostname or '?', abandoned)

	async def _run(self, job: Callable[[], Awaitable[T]], timeout: int, label: str, abandoned: Callable[[float, bool], T], look: bool = True, within: float | None = None) -> T:
		await self._take_browser(look, within)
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
			return abandoned(round(time.monotonic() - started, 1), tracker.pressed)
		finally:
			if not task.done():
				task.cancel()
				try:
					await task
				except (asyncio.CancelledError, Exception):
					pass
			self.completed += 1
			self._give_back(look)
