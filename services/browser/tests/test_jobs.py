"""The job queue's hard cap: time a person spends passing a human check (`own` mode) is exempt, capped per wait."""

from __future__ import annotations

import asyncio

import pytest

from app import jobs
from app.models import CheckRequest, CheckResult, FillRequest, FillResult, PageRequest, PageResult, SearchRequest, SearchResult
from app.waits import PersonWait, current_person_wait

REQ = {
	'url': 'https://www.example-broker.com/privacy/optout',
	'values': {'fullName': 'Jane Q Public'},
	'goal': 'Submit a deletion request',
	'timeoutSeconds': 30,
}


def done(req: FillRequest) -> FillResult:
	return FillResult(outcome='submitted', finalUrl=None, screenshot=None, notes='done', steps=0, model='m', seconds=0.1)


def test_person_wait_caps_each_wait(monkeypatch):
	import app.waits as waits

	clock = {'t': 100.0}
	monkeypatch.setattr(waits.time, 'monotonic', lambda: clock['t'])
	tracker = PersonWait(0.2)
	tracker.start()
	clock['t'] += 5.0
	tracker.finish()
	assert tracker.waited == 0.2


async def test_person_wait_is_exempt_from_the_hard_cap(monkeypatch):
	monkeypatch.setattr(jobs, 'HARD_CAP_GRACE', -29.8)  # 30s timeout -> 0.2s hard cap

	async def runner(req: FillRequest) -> FillResult:
		tracker = current_person_wait()
		tracker.start()
		await asyncio.sleep(0.6)
		tracker.finish()
		return done(req)

	queue = jobs.JobQueue(runner, 1, 1, person_wait_seconds=180)
	res = await queue.submit(FillRequest(**REQ))
	assert res.outcome == 'submitted'


async def test_the_person_wait_exemption_is_capped(monkeypatch):
	monkeypatch.setattr(jobs, 'HARD_CAP_GRACE', -29.8)  # 0.2s hard cap

	async def runner(req: FillRequest) -> FillResult:
		tracker = current_person_wait()
		tracker.start()
		await asyncio.sleep(0.6)
		tracker.finish()  # 0.6s wait, but only 0.05s may be exempt
		return done(req)

	queue = jobs.JobQueue(runner, 1, 1, person_wait_seconds=0.05)
	res = await queue.submit(FillRequest(**REQ))
	assert res.outcome == 'unavailable' and 'abandoned' in res.notes


async def test_a_hung_job_is_still_abandoned(monkeypatch):
	monkeypatch.setattr(jobs, 'HARD_CAP_GRACE', -29.8)

	async def runner(req: FillRequest) -> FillResult:
		await asyncio.sleep(10)
		return done(req)

	queue = jobs.JobQueue(runner, 1, 1)
	res = await queue.submit(FillRequest(**REQ))
	assert res.outcome == 'unavailable' and res.reason == 'abandoned' and 'abandoned' in res.notes


async def test_a_job_abandoned_after_a_button_press_may_have_been_sent(monkeypatch):
	monkeypatch.setattr(jobs, 'HARD_CAP_GRACE', -29.8)

	async def runner(req: FillRequest) -> FillResult:
		current_person_wait().pressed = True  # what GuardedTools records when the model presses a button
		await asyncio.sleep(10)
		return done(req)

	res = await jobs.JobQueue(runner, 1, 1).submit(FillRequest(**REQ))
	# Not "failed" and not "unavailable": either would let the same form be sent again at once.
	assert res.outcome == 'unconfirmed' and res.submitPressed is True


async def test_old_results_are_forgotten(monkeypatch):
	async def runner(req: FillRequest) -> FillResult:
		return done(req)

	queue = jobs.JobQueue(runner, 1, 1)
	await queue.submit(FillRequest(**REQ, jobKey='req-aaaaaaaa:form:0'))
	assert queue.lookup('req-aaaaaaaa:form:0').outcome == 'submitted'
	monkeypatch.setattr(jobs, 'RESULT_TTL_SECONDS', -1)
	assert queue.lookup('req-aaaaaaaa:form:0') is None


async def test_a_site_check_gives_way_to_customers():
	free = asyncio.Event()

	async def runner(req: FillRequest) -> FillResult:
		await free.wait()
		return done(req)

	async def look(_: CheckRequest) -> CheckResult:
		return CheckResult(result='works', seconds=0.1)

	check = CheckRequest(url='https://people.example/', domains=['people.example'])
	queue = jobs.JobQueue(runner, 2, 2)
	customer = asyncio.ensure_future(queue.submit(FillRequest(**REQ)))
	await asyncio.sleep(0)
	# One browser is free, and it is kept for the next customer. Turned away at once, never queued.
	with pytest.raises(jobs.QueueFull):
		await asyncio.wait_for(queue.submit_check(check, look), timeout=1)
	assert queue.waiting == 0
	free.set()
	assert (await customer).outcome == 'submitted'
	assert (await queue.submit_check(check, look)).result == 'works'


# ───────────── one browser is kept free for removal ─────────────

SEARCH = SearchRequest(url='https://people.example/find', domains=['people.example'], inputs={'fullName': 'Jane Public'}, timeoutSeconds=30)
PAGE = PageRequest(url='https://people.example/p/1', domains=['people.example'], timeoutSeconds=30)


class Desk:
	"""A queue whose jobs run until the test lets them go, in the order they started."""

	def __init__(self, concurrency: int, queue_max: int = 5, wait: float | None = None):
		self.started: list[str] = []
		self.gates: list[asyncio.Event] = []
		self.queue = jobs.JobQueue(self._form, concurrency, queue_max, self._search, queue_wait_seconds=wait)

	async def _hold(self, what: str) -> None:
		gate = asyncio.Event()
		self.started.append(what)
		self.gates.append(gate)
		await gate.wait()

	async def _form(self, req: FillRequest) -> FillResult:
		await self._hold('form')
		return done(req)

	async def _search(self, req: SearchRequest) -> SearchResult:
		await self._hold('search')
		return SearchResult(outcome='none', candidates=[], finalUrl=None, screenshot=None, notes='', steps=0, model='', seconds=0)

	async def _page(self, req: PageRequest) -> PageResult:
		await self._hold('page')
		return PageResult(outcome='read', seconds=0)

	async def send(self, what: str) -> asyncio.Task:
		job = {'form': lambda: self.queue.submit(FillRequest(**REQ)), 'search': lambda: self.queue.submit_search(SEARCH), 'page': lambda: self.queue.submit_page(PAGE, self._page)}[what]
		task = asyncio.ensure_future(job())
		await asyncio.sleep(0.01)
		return task

	async def end(self, *tasks: asyncio.Task) -> None:
		while not all(t.done() for t in tasks):
			for gate in self.gates:
				gate.set()
			await asyncio.sleep(0.01)
		await asyncio.gather(*tasks, return_exceptions=True)
		assert (self.queue.running, self.queue.looking, self.queue.waiting) == (0, 0, 0)


@pytest.mark.parametrize(('browsers', 'at_once'), [(1, 1), (2, 1), (3, 2), (4, 3)])
async def test_searches_and_pages_never_take_the_last_browser(browsers, at_once):
	desk = Desk(browsers)
	looks = [await desk.send('search' if i % 2 else 'page') for i in range(4)]
	assert len(desk.started) == at_once and desk.queue.look_max == at_once
	form = await desk.send('form')
	assert (desk.started[-1] == 'form') is (browsers > 1)  # an opt-out starts while a scan is running
	await desk.end(form, *looks)


async def test_forms_may_use_every_browser():
	desk = Desk(2)
	forms = [await desk.send('form') for _ in range(2)]
	assert desk.started == ['form', 'form']
	await desk.end(*forms)


async def test_with_one_browser_a_waiting_form_goes_before_waiting_searches():
	desk = Desk(1)
	tasks = [await desk.send(w) for w in ('search', 'search', 'page', 'form')]
	desk.gates[0].set()
	await asyncio.sleep(0.02)
	assert desk.started == ['search', 'form']
	await desk.end(*tasks)
	assert desk.started == ['search', 'form', 'search', 'page']


async def test_a_long_line_of_searches_does_not_turn_a_form_away():
	desk = Desk(1, queue_max=2)
	tasks = [await desk.send('search') for _ in range(3)]
	with pytest.raises(jobs.QueueFull):
		await desk.queue.submit_search(SEARCH)
	form = await desk.send('form')
	assert not form.done()  # it waits; it is not refused
	await desk.end(form, *tasks)


async def test_a_job_that_waited_too_long_or_hung_up_leaves_the_line():
	desk = Desk(2, wait=0.05)
	first = await desk.send('search')
	with pytest.raises(jobs.QueueFull):
		await desk.queue.submit_search(SEARCH)
	desk.queue._queue_wait_seconds = None
	gone = await desk.send('search')
	gone.cancel()
	await asyncio.sleep(0.01)
	assert desk.queue.waiting == 0 and desk.started == ['search']
	await desk.end(first)


async def test_a_form_may_ask_not_to_wait_as_long_as_the_line_allows():
	desk = Desk(1, wait=5)
	first = await desk.send('search')
	with pytest.raises(jobs.QueueFull):
		await desk.queue.submit(FillRequest(**REQ).model_copy(update={'startWithinSeconds': 0.05}))
	assert desk.started == ['search'] and desk.queue.waiting == 0
	await desk.end(first)
	# With a browser free it starts at once.
	form = asyncio.ensure_future(desk.queue.submit(FillRequest(**{**REQ, 'startWithinSeconds': 1})))
	await asyncio.sleep(0.01)
	assert desk.started == ['search', 'form']
	await desk.end(form)


async def test_a_browser_handed_to_a_caller_that_just_hung_up_goes_to_the_next():
	desk = Desk(1)
	first, gone, last = [await desk.send('form') for _ in range(3)]
	desk.gates[0].set()
	await first
	gone.cancel()  # its turn has come, but it has not run yet
	await asyncio.sleep(0.02)
	assert desk.queue.running == 1
	await desk.end(gone, last)


async def test_a_page_job_that_hangs_is_our_failure(monkeypatch):
	monkeypatch.setattr(jobs, 'HARD_CAP_GRACE', -29.8)
	desk = Desk(2)
	res = await desk.queue.submit_page(PAGE, desk._page)
	assert (res.outcome, res.why, res.reason) == ('failed', 'cut_off', 'browser_error')
