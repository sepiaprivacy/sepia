"""API schema tests with the agent replaced by a fake runner."""

from __future__ import annotations

import asyncio
import base64

import httpx
import pytest

from app.config import Settings
from app.main import create_app
from app.models import FillRequest, FillResult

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

CONTRACT_KEYS = {'outcome', 'finalUrl', 'screenshot', 'notes', 'steps', 'model', 'seconds'}


def settings(**over) -> Settings:
	base = dict(openrouter_api_key=None, model='test/model', headless=True, concurrency=2, queue_max=20, max_steps=10,
		executable_path=None, coordinate_clicks=True, captcha_attempts=3)
	base.update(over)
	return Settings(**base)


def client(runner, **over) -> httpx.AsyncClient:
	app = create_app(settings(**over), runner=runner)
	return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')


async def ok_runner(req: FillRequest) -> FillResult:
	return FillResult(outcome='submitted', finalUrl=req.url + '/thanks', screenshot=PNG_1PX, notes='done', steps=7,
		model=req.model or 'test/model', seconds=12.5)


async def test_health():
	async with client(ok_runner) as c:
		r = await c.get('/health')
	assert r.status_code == 200
	body = r.json()
	assert body['ok'] is True and body['concurrency'] == 2 and body['modelKey'] is False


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
	# defaults and list values come through as the contract defines them
	assert seen[0].timeoutSeconds == 300
	assert seen[0].values['otherEmails'] == ['jane@example.org']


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


async def test_hard_cap_turns_a_hung_job_into_failed(monkeypatch):
	import app.jobs as jobs

	monkeypatch.setattr(jobs, 'HARD_CAP_GRACE', -29.8)  # 30s timeout -> 0.2s hard cap

	async def hang(req: FillRequest) -> FillResult:
		await asyncio.sleep(10)
		raise AssertionError('unreachable')

	async with client(hang) as c:
		body = (await c.post('/fill', json={**GOOD, 'timeoutSeconds': 30})).json()
	assert body['outcome'] == 'failed' and 'abandoned' in body['notes']


async def test_missing_api_key_fails_cleanly():
	from app.agent import run_fill

	res = await run_fill(FillRequest(**GOOD), settings(openrouter_api_key=None))
	assert res.outcome == 'failed' and 'OPENROUTER_API_KEY' in res.notes and res.model == 'test/model'


async def test_fill_logs_the_host_only(caplog):
	"""A form address can be a one-time confirmation link: its path and token never reach the log."""
	secret = {**GOOD, 'url': 'https://www.example-broker.com/confirm/jane-q-public?token=SECRET-TOKEN-123'}
	with caplog.at_level('INFO'):
		async with client(ok_runner) as c:
			r = await c.post('/fill', json=secret)
	assert r.status_code == 200
	logged = '\n'.join(rec.getMessage() for rec in caplog.records)
	assert 'www.example-broker.com' in logged
	assert 'SECRET-TOKEN-123' not in logged and 'jane-q-public' not in logged
