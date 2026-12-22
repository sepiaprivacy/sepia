"""Time a job spends waiting for a person to pass a human check.

`GuardedTools.wait_for_person` records each wait here; `jobs.JobQueue` reads the total so its hard cap can exempt it.
Keeping it in its own module keeps `jobs.py` free of the browser_use import. One tracker per job: the queue installs a
fresh one with `start_person_wait`, and the agent's `wait_for_person` finds it through the context variable (concurrent
jobs run in separate tasks, so they never see each other's)."""

from __future__ import annotations

import contextvars
import time


class PersonWait:
	"""The wait a job has accumulated. Each individual wait counts at most `limit` seconds (`wait_for_person` ends a
	single wait at `BROWSER_PERSON_WAIT_SECONDS` anyway; the cap is a belt-and-braces bound)."""

	def __init__(self, limit: float):
		self.limit = max(0.0, float(limit))
		self.waited = 0.0
		self.waiting = False
		self._started = 0.0
		# A button was pressed after the last typed value (set by GuardedTools). The queue reads it when it has to
		# abandon a job: a form that may have been sent is reported as unconfirmed, never as "not sent".
		self.pressed = False

	def start(self) -> None:
		self.waiting = True
		self._started = time.monotonic()

	def finish(self) -> None:
		if self.waiting:
			self.waited += min(max(0.0, time.monotonic() - self._started), self.limit)
		self.waiting = False


_current: contextvars.ContextVar[PersonWait | None] = contextvars.ContextVar('sepia_person_wait', default=None)


def start_person_wait(limit: float) -> PersonWait:
	"""Install a fresh tracker for this job and return it."""
	tracker = PersonWait(limit)
	_current.set(tracker)
	return tracker


def current_person_wait() -> PersonWait | None:
	"""The tracker installed for the running job, or None (unit tests, non-queued runs)."""
	return _current.get()


__all__ = ['PersonWait', 'current_person_wait', 'start_person_wait']
