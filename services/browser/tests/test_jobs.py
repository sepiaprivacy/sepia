"""The job queue's hard cap: time a person spends passing a human check (`own` mode) is exempt, capped per wait."""

from __future__ import annotations

import asyncio

from app import jobs
from app.models import FillRequest, FillResult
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
	assert res.outcome == 'failed' and 'abandoned' in res.notes


async def test_a_hung_job_is_still_abandoned(monkeypatch):
	monkeypatch.setattr(jobs, 'HARD_CAP_GRACE', -29.8)

	async def runner(req: FillRequest) -> FillResult:
		await asyncio.sleep(10)
		return done(req)

	queue = jobs.JobQueue(runner, 1, 1)
	res = await queue.submit(FillRequest(**REQ))
	assert res.outcome == 'failed' and 'abandoned' in res.notes
