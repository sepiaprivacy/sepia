"""MODEL_BASE_URL: the browser service talks to any OpenAI-compatible server instead of OpenRouter. The server here is
a local stand-in that answers in the wire format Ollama, LM Studio and llama.cpp use, so the request really goes over
HTTP and the answer is really parsed."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from browser_use.llm.messages import UserMessage
from browser_use.llm.openai.chat import ChatOpenAI
from browser_use.llm.openrouter.chat import ChatOpenRouter
from pydantic import BaseModel

from app.agent import make_llm, run_fill
from app.config import DEFAULT_MODEL, OPENROUTER_BASE_URL, Settings
from app.models import FillRequest

from .test_api import GOOD, settings


class Verdict(BaseModel):
	found: bool
	name: str


@pytest.fixture
def endpoint():
	"""A local OpenAI-compatible server. Yields (base_url, seen requests)."""
	seen: list[dict] = []

	class Handler(BaseHTTPRequestHandler):
		def do_POST(self):  # noqa: N802
			body = json.loads(self.rfile.read(int(self.headers['content-length'])))
			seen.append({'path': self.path, 'authorization': self.headers.get('authorization'), 'body': body})
			content = '{"found": true, "name": "Jordan Lee"}' if 'response_format' in body else 'hello from the local model'
			out = json.dumps({
				'id': 'c1', 'object': 'chat.completion', 'created': 1, 'model': body['model'],
				'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': content}, 'finish_reason': 'stop'}],
				'usage': {'prompt_tokens': 5, 'completion_tokens': 5, 'total_tokens': 10},
			}).encode()
			self.send_response(200)
			self.send_header('content-type', 'application/json')
			self.send_header('content-length', str(len(out)))
			self.end_headers()
			self.wfile.write(out)

		def log_message(self, *_):
			pass

	server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
	threading.Thread(target=server.serve_forever, daemon=True).start()
	try:
		yield f'http://127.0.0.1:{server.server_port}/v1', seen
	finally:
		server.shutdown()
		server.server_close()


def test_default_is_openrouter():
	llm = make_llm('some/model', settings(openrouter_api_key='sk-or-x'))
	assert isinstance(llm, ChatOpenRouter) and str(llm.base_url) == OPENROUTER_BASE_URL


def test_settings_from_env(monkeypatch):
	for name in ('MODEL_BASE_URL', 'MODEL_API_KEY', 'BROWSER_MODEL', 'OPENROUTER_API_KEY'):
		monkeypatch.delenv(name, raising=False)
	plain = Settings.from_env()
	assert plain.model_base_url is None and plain.model == DEFAULT_MODEL
	assert plain.model_problem(plain.model) == 'OPENROUTER_API_KEY is not set on the browser service.'

	monkeypatch.setenv('MODEL_BASE_URL', 'http://localhost:11434/v1/')
	local = Settings.from_env()
	# The OpenRouter default id means nothing to another server, so there is no default model.
	assert local.model_base_url == 'http://localhost:11434/v1' and local.model == ''
	assert 'BROWSER_MODEL is not set' in (local.model_problem(local.model) or '')

	monkeypatch.setenv('BROWSER_MODEL', 'qwen3-vl:8b')
	ready = Settings.from_env()
	assert ready.model == 'qwen3-vl:8b' and ready.model_problem(ready.model) is None

	monkeypatch.setenv('MODEL_BASE_URL', 'localhost:11434')
	with pytest.raises(ValueError, match='MODEL_BASE_URL must be a full address'):
		Settings.from_env()


async def test_requests_go_to_the_custom_endpoint_without_the_openrouter_key(endpoint):
	base_url, seen = endpoint
	llm = make_llm('qwen3-vl:8b', settings(openrouter_api_key='sk-or-must-not-leak', model_base_url=base_url))
	assert isinstance(llm, ChatOpenAI)

	text = await llm.ainvoke([UserMessage(content='Say hello.')])
	assert text.completion == 'hello from the local model'

	structured = await llm.ainvoke([UserMessage(content='Is Jordan Lee on this page?')], output_format=Verdict)
	assert structured.completion == Verdict(found=True, name='Jordan Lee')

	assert len(seen) == 2
	for req in seen:
		assert req['path'] == '/v1/chat/completions'
		assert req['authorization'] == 'Bearer not-needed'
		assert req['body']['model'] == 'qwen3-vl:8b'
	assert seen[1]['body']['response_format']['type'] == 'json_schema'


async def test_the_endpoint_key_is_sent_when_set(endpoint):
	base_url, seen = endpoint
	llm = make_llm('m', settings(model_base_url=base_url, model_api_key='local-key'))
	await llm.ainvoke([UserMessage(content='hi')])
	assert seen[0]['authorization'] == 'Bearer local-key'


async def test_a_form_job_says_which_setting_is_missing():
	res = await run_fill(FillRequest(**GOOD), settings(model='', model_base_url='http://127.0.0.1:9/v1'))
	# A missing setting is ours to fix, not the broker's form failing: the run is `unavailable`, and says which setting.
	assert res.outcome == 'unavailable' and res.reason == 'no_model_key' and 'BROWSER_MODEL is not set' in res.notes


async def test_health_reports_whether_the_model_can_be_used():
	from .test_api import client

	async def never(_):
		raise AssertionError('unreachable')

	async with client(never, model='', model_base_url='http://127.0.0.1:9/v1') as c:
		assert (await c.get('/health')).json()['modelKey'] is False
	async with client(never, model='qwen3-vl:8b', model_base_url='http://127.0.0.1:9/v1') as c:
		assert (await c.get('/health')).json()['modelKey'] is True
	async with client(never) as c:
		assert (await c.get('/health')).json()['modelKey'] is False
