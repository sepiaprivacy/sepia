"""Which model providers may see a prompt. The request is captured at the HTTP layer, so this is what OpenRouter would
really receive, with no network call."""

from __future__ import annotations

import json

import httpx
import pytest
from browser_use.llm.messages import UserMessage

from app.agent import make_llm
from app.config import Settings, provider_preferences


def _settings(**over) -> Settings:
	base = dict(openrouter_api_key='test-key', model='some-lab/a-model', headless=True, concurrency=1, queue_max=1, max_steps=5,
		executable_path=None, coordinate_clicks=False, captcha_attempts=1)
	base.update(over)
	return Settings(**base)


def test_preferences_always_deny_data_collection():
	assert provider_preferences(_settings()) == {'data_collection': 'deny', 'zdr': True}
	assert provider_preferences(_settings(openrouter_providers=('anthropic', 'google-vertex'))) == {
		'data_collection': 'deny', 'zdr': True, 'only': ['anthropic', 'google-vertex']}
	# Zero retention can be given up for a model without such an endpoint. Data collection cannot be allowed.
	assert provider_preferences(_settings(openrouter_zdr=False)) == {'data_collection': 'deny'}


def test_settings_read_the_allow_list_from_the_environment(monkeypatch):
	monkeypatch.setenv('OPENROUTER_PROVIDERS', ' Anthropic, google-vertex ,,')
	monkeypatch.setenv('OPENROUTER_ZDR', 'off')
	s = Settings.from_env()
	assert s.openrouter_providers == ('anthropic', 'google-vertex')
	assert s.openrouter_zdr is False
	monkeypatch.delenv('OPENROUTER_PROVIDERS')
	monkeypatch.delenv('OPENROUTER_ZDR')
	s = Settings.from_env()
	assert s.openrouter_providers == () and s.openrouter_zdr is True


async def test_every_model_request_carries_the_provider_rules():
	seen: list[httpx.Request] = []

	def handler(request: httpx.Request) -> httpx.Response:
		seen.append(request)
		# What OpenRouter answers when no provider meets the rules: the job fails, nothing falls back.
		return httpx.Response(404, json={'error': {'message': 'No endpoints found matching your data policy', 'code': 404}})

	llm = make_llm('some-lab/a-model', _settings(openrouter_providers=('anthropic',)))
	llm.http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
	llm.max_retries = 0
	with pytest.raises(Exception):
		await llm.ainvoke([UserMessage(content='hello')])

	assert seen, 'no request was made'
	for request in seen:
		assert request.url.host == 'openrouter.ai'
		body = json.loads(request.content)
		assert body['provider'] == {'data_collection': 'deny', 'zdr': True, 'only': ['anthropic']}
		# Nothing that tells the provider which app is calling.
		assert 'http-referer' not in request.headers and 'x-title' not in request.headers
