"""The job queue's hard cap: time a person spends passing a human check (`own` mode) is exempt, capped per wait."""

from __future__ import annotations

import asyncio

import pytest

from app import jobs
from app.models import CheckRequest, CheckResult, FillRequest, FillResult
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
