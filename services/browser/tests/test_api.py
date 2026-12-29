"""API schema tests with the agent replaced by a fake runner."""

from __future__ import annotations

import asyncio
import base64

import httpx
import pytest

from app.config import Settings
from app.main import create_app
from app.models import FillProof, FillRequest, FillResult

PNG_1PX = base64.b64encode(bytes.fromhex(
	'89504e470d0a1a0a0000000d4948445200000001000000010806000000'
	'1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082'
)).decode()

GOOD = {
	'url': 'https://www.example-broker.com/privacy/optout',
	'values': {
		'fullName': 'Jane Q Public',
		'firstName': 'Jane',
		'lastName': 'Q Public',
		'email': 'jane.abc123@mail.localhost',
		'otherEmails': ['jane@example.org'],
		'city': '',
		'region': 'CA',
		'country': 'US',
		'requestText': 'Please delete all personal information you hold about me. Reference BH-123.',
	},
	'goal': 'Submit a deletion and do-not-sell request',
}

CONTRACT_KEYS = {
	'outcome', 'finalUrl', 'screenshot', 'notes', 'steps', 'model', 'seconds',
	# evidence and cost, read by code (packages/contracts FillResult)
	'kind', 'confirmation', 'filled', 'submitPressed', 'missing', 'reason', 'costUsd', 'promptTokens', 'completionTokens',
	# which record a people-search run acted on, as code saw it
	'picked', 'fitting', 'typedKeys', 'pickedOnPage', 'sameNameShown', 'otherRecordClicks',
}


def settings(**over) -> Settings:
	base = dict(openrouter_api_key=None, model='test/model', headless=True, concurrency=2, queue_max=20, max_steps=10,
		executable_path=None, coordinate_clicks=True)
	base.update(over)
	return Settings(**base)


def client(runner, **over) -> httpx.AsyncClient:
	app = create_app(settings(**over), runner=runner)
	return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://localhost')


async def ok_runner(req: FillRequest) -> FillResult:
	return FillResult(outcome='submitted', finalUrl=req.url + '/thanks', screenshot=PNG_1PX, notes='done', steps=7,
		model=req.model or 'test/model', seconds=12.5)


async def test_health():
	async with client(ok_runner) as c:
		r = await c.get('/health')
	assert r.status_code == 200
	body = r.json()
	assert body['ok'] is True and body['concurrency'] == 2 and body['modelKey'] is False
	assert body['searchConcurrency'] == 1  # one browser stays free for removal


async def test_fill_returns_contract_shape():
	seen: list[FillRequest] = []

	async def runner(req: FillRequest) -> FillResult:
		seen.append(req)
		return await ok_runner(req)

	async with client(runner) as c:
		r = await c.post('/fill', json=GOOD)
	assert r.status_code == 200, r.text
	body = r.json()
	assert set(body) == CONTRACT_KEYS
	assert body['outcome'] == 'submitted'
	assert body['finalUrl'].endswith('/thanks')
	assert base64.b64decode(body['screenshot']).startswith(b'\x89PNG')
	assert isinstance(body['steps'], int) and isinstance(body['seconds'], float)
	assert body['costUsd'] is None and body['filled'] == [] and body['submitPressed'] is False and body['kind'] == 'form'
	# defaults and list values come through as the contract defines them
	assert seen[0].timeoutSeconds == 300 and seen[0].kind == 'form' and seen[0].jobKey is None
	assert seen[0].values['otherEmails'] == ['jane@example.org']


async def test_the_proof_of_a_form_is_sent_when_there_is_one():
	async def runner(req: FillRequest) -> FillResult:
		proof = FillProof(startUrl=req.url, startedAt=1, finishedAt=3, pressedAt=2, browser='local')
		return (await ok_runner(req)).model_copy(update={'proof': proof})

	async with client(runner) as c:
		body = (await c.post('/fill', json=GOOD)).json()
	assert set(body) == CONTRACT_KEYS | {'proof'}
	assert set(body['proof']) == {'startUrl', 'finalUrl', 'pageTitle', 'startedAt', 'finishedAt', 'answer', 'httpStatus', 'browser', 'pressedAt', 'humanCheck'}


async def test_fill_nullable_fields_serialize_as_null():
	async def runner(req: FillRequest) -> FillResult:
		return FillResult(outcome='failed', finalUrl=None, screenshot=None, notes='x', steps=0, model='m', seconds=0.1)

	async with client(runner) as c:
		body = (await c.post('/fill', json=GOOD)).json()
	assert body['finalUrl'] is None and body['screenshot'] is None


@pytest.mark.parametrize('patch', [
	{'url': 'not a url'},
	{'url': 'ftp://example.com/form'},
	{'timeoutSeconds': 10},
	{'timeoutSeconds': 1000},
	{'timeoutSeconds': 60.5},
	{'values': {'fullName': 5}},
	{'goal': None},
	{'kind': 'search'},
	{'jobKey': 'short'},
	{'jobKey': 'has spaces in it'},
])
async def test_fill_rejects_bad_requests(patch):
	body = {**GOOD, **patch}
	if patch.get('goal', 1) is None:
		del body['goal']
	async with client(ok_runner) as c:
		r = await c.post('/fill', json=body)
	assert r.status_code == 400, r.text
	assert r.json()['error'] == 'invalid_request'


async def test_model_override_passes_through():
	async with client(ok_runner) as c:
		body = (await c.post('/fill', json={**GOOD, 'model': 'vendor/other-model'})).json()
	assert body['model'] == 'vendor/other-model'


async def test_concurrency_limit_and_queue():
	running = 0
	peak = 0
	gate = asyncio.Event()

	async def slow(req: FillRequest) -> FillResult:
		nonlocal running, peak
		running += 1
		peak = max(peak, running)
		await gate.wait()
		running -= 1
		return await ok_runner(req)

	async with client(slow, concurrency=2, queue_max=2) as c:
		tasks = [asyncio.create_task(c.post('/fill', json=GOOD)) for _ in range(4)]
		await asyncio.sleep(0.2)
		assert running == 2  # two run, two wait
		over = await c.post('/fill', json=GOOD)  # fifth: queue full
		assert over.status_code == 503
		gate.set()
		results = await asyncio.gather(*tasks)
	assert [r.status_code for r in results] == [200] * 4
	assert peak == 2


async def test_hard_cap_turns_a_hung_job_into_unavailable(monkeypatch):
	import app.jobs as jobs

	monkeypatch.setattr(jobs, 'HARD_CAP_GRACE', -29.8)  # 30s timeout -> 0.2s hard cap

	async def hang(req: FillRequest) -> FillResult:
		await asyncio.sleep(10)
		raise AssertionError('unreachable')

	async with client(hang) as c:
		body = (await c.post('/fill', json={**GOOD, 'timeoutSeconds': 30})).json()
	# Our browser hung: that is not the site's failure.
	assert body['outcome'] == 'unavailable' and body['reason'] == 'abandoned' and 'abandoned' in body['notes']


async def test_missing_api_key_is_our_outage_not_the_sites_failure():
	from app.agent import run_fill

	res = await run_fill(FillRequest(**GOOD), settings(openrouter_api_key=None))
	assert res.outcome == 'unavailable' and res.reason == 'no_model_key'
	assert 'OPENROUTER_API_KEY' in res.notes and res.model == 'test/model'


KEYED = {**GOOD, 'jobKey': 'req-1a2b3c4d:form:0'}


async def test_a_job_key_runs_the_form_once_however_often_it_is_sent():
	runs = 0
	gate = asyncio.Event()

	async def slow(req: FillRequest) -> FillResult:
		nonlocal runs
		runs += 1
		await gate.wait()
		return await ok_runner(req)

	async with client(slow) as c:
		first = asyncio.create_task(c.post('/fill', json=KEYED))
		await asyncio.sleep(0.1)
		# The API gave up waiting and sends the same attempt again: it joins the running job.
		second = asyncio.create_task(c.post('/fill', json=KEYED))
		await asyncio.sleep(0.1)
		assert (await c.get(f"/fill/{KEYED['jobKey']}")).status_code == 202
		gate.set()
		a, b = await asyncio.gather(first, second)
		# And after it finished, the stored result is returned instead of a new run.
		third = await c.post('/fill', json=KEYED)
		stored = await c.get(f"/fill/{KEYED['jobKey']}")
	assert runs == 1
	assert a.json() == b.json() == third.json() == stored.json()
	assert stored.status_code == 200 and stored.json()['outcome'] == 'submitted'


async def test_a_caller_that_hangs_up_does_not_stop_or_lose_the_job():
	gate = asyncio.Event()

	async def slow(req: FillRequest) -> FillResult:
		await gate.wait()
		return await ok_runner(req)

	async with client(slow) as c:
		gone = asyncio.create_task(c.post('/fill', json=KEYED))
		await asyncio.sleep(0.1)
		gone.cancel()
		await asyncio.sleep(0.05)
		assert (await c.get(f"/fill/{KEYED['jobKey']}")).status_code == 202
		gate.set()
		await asyncio.sleep(0.05)
		picked_up = await c.get(f"/fill/{KEYED['jobKey']}")
	assert picked_up.status_code == 200 and picked_up.json()['outcome'] == 'submitted'


async def test_an_unknown_job_key_is_404():
	async with client(ok_runner) as c:
		assert (await c.get('/fill/req-00000000:form:9')).status_code == 404


async def test_a_job_that_cannot_get_a_browser_in_time_is_turned_away_unstarted():
	runs = 0
	gate = asyncio.Event()

	async def slow(req: FillRequest) -> FillResult:
		nonlocal runs
		runs += 1
		await gate.wait()
		return await ok_runner(req)

	async with client(slow, concurrency=1, queue_wait_seconds=0.2) as c:
		busy = asyncio.create_task(c.post('/fill', json=GOOD))
		await asyncio.sleep(0.05)
		late = await c.post('/fill', json=KEYED)
		assert late.status_code == 503 and late.headers['retry-after'] == '60'
		# It never started, so nothing is stored under its key and the same attempt may be sent again.
		assert (await c.get(f"/fill/{KEYED['jobKey']}")).status_code == 404
		gate.set()
		assert (await busy).status_code == 200
		assert (await c.post('/fill', json=KEYED)).status_code == 200
	assert runs == 2


async def test_fill_logs_the_host_only(caplog):
	link = 'https://www.example-broker.com/confirm?token=SECRET-TOKEN&email=jane%40example.org'
	with caplog.at_level('INFO'):
		async with client(ok_runner) as c:
			assert (await c.post('/fill', json={**GOOD, 'url': link, 'kind': 'confirm'})).status_code == 200
	text = caplog.text
	assert 'www.example-broker.com' in text
	assert 'SECRET-TOKEN' not in text and 'jane' not in text and '/confirm' not in text


# The service listens where the person's everyday browser can reach it (127.0.0.1). A page that points its own domain
# at 127.0.0.1 (DNS rebinding) must not be able to post jobs: such a request carries the page's domain as Host.


@pytest.mark.parametrize('host', ['evil.example', 'evil.example:8790', 'localhost.evil.example', '127.0.0.1.evil.example:8790'])
async def test_a_request_under_an_unknown_name_is_refused(host):
	ran = []

	async def runner(req: FillRequest) -> FillResult:
		ran.append(req)
		return await ok_runner(req)

	async with client(runner) as c:
		assert (await c.get('/health', headers={'host': host})).status_code == 400
		assert (await c.post('/fill', json=GOOD, headers={'host': host})).status_code == 400
		assert (await c.post('/search', json={}, headers={'host': host})).status_code == 400
	assert ran == []


@pytest.mark.parametrize('host', ['localhost:8790', '127.0.0.1:8791', 'browser:8790', 'host.docker.internal:8791', 'LOCALHOST'])
async def test_the_names_sepia_itself_uses_are_served(host):
	async with client(ok_runner) as c:
		assert (await c.get('/health', headers={'host': host})).status_code == 200
		assert (await c.post('/fill', json=GOOD, headers={'host': host})).status_code == 200


async def test_more_names_can_be_allowed_by_setting(monkeypatch):
	monkeypatch.setenv('BROWSER_ALLOWED_HOSTS', ' 10.0.0.7, Worker.internal ')
	assert Settings.from_env().allowed_hosts == ('10.0.0.7', 'worker.internal')
	async with client(ok_runner, allowed_hosts=('10.0.0.7',)) as c:
		assert (await c.get('/health', headers={'host': '10.0.0.7:8790'})).status_code == 200
		assert (await c.get('/health', headers={'host': '10.0.0.8:8790'})).status_code == 400


# Refusing sites on this computer and network must not depend on how the service was started: it follows MODE.


@pytest.mark.parametrize(('mode', 'explicit', 'expected'), [
	('self', None, True),
	('cloud', None, True),
	(' Self ', '', True),  # compose passes an unset value as an empty string
	('dev', None, False),
	(None, None, False),
	('self', 'false', False),  # an explicit choice wins
	('dev', 'true', True),
])
def test_private_addresses_are_refused_by_default_wherever_real_requests_run(monkeypatch, mode, explicit, expected):
	for name, value in (('MODE', mode), ('BROWSER_BLOCK_PRIVATE', explicit)):
		monkeypatch.delenv(name, raising=False) if value is None else monkeypatch.setenv(name, value)
	assert Settings.from_env().block_private is expected


@pytest.mark.parametrize(('setting', 'writes'), [(None, False), ('warning', False), ('info', True)])
def test_the_log_holds_what_was_typed_only_when_asked_to(setting: str | None, writes: bool):
	"""In a process of its own, as the service starts: the level holds after browser_use was loaded, which happens with the first job."""
	import os
	import subprocess
	import sys

	env = {k: v for k, v in os.environ.items() if k != 'BROWSER_USE_LOGGING_LEVEL'} | ({'BROWSER_USE_LOGGING_LEVEL': setting} if setting else {})
	code = "import app.main, app.agent, logging; logging.getLogger('browser_use.agent.service').info('typed Jordan Testperson')"
	done = subprocess.run([sys.executable, '-c', code], capture_output=True, text=True, env=env, timeout=60)
	assert done.returncode == 0, done.stderr
	assert ('Jordan Testperson' in done.stdout + done.stderr) is writes
