"""A fake chat model for Browser Use: reads the browser state it is shown and answers with scripted actions.

It implements Browser Use's BaseChatModel protocol (`model`, `provider`, `name`, `ainvoke`), so the real agent loop,
real Chromium and our guarded tools all run; only the thinking is scripted.
"""

from __future__ import annotations

import re
from typing import Any

from browser_use.llm.views import ChatInvokeCompletion

_ELEMENT = re.compile(r'\[(\d+)\]<(input|textarea|button|select)\b([^>]*)>')
_NAME = re.compile(r'\bname=([\w-]+)')


def _text_of(message: Any) -> str:
	content = getattr(message, 'content', '')
	if isinstance(content, str):
		return content
	parts = []
	for part in content or []:
		text = getattr(part, 'text', None)
		if text:
			parts.append(text)
	return '\n'.join(parts)


def _state(messages: list[Any]) -> str:
	for m in reversed(messages):
		text = _text_of(m)
		if '<browser_state>' in text:
			return text
	return ''


class ScriptedLLM:
	"""`fill` maps a form field name to the text to type. Fields not in `fill` are left alone."""

	_verified_api_keys = True

	def __init__(self, fill: dict[str, str], *, on_confirmation: str = 'Thank you', missing_field_outcome: str = 'needs_id', missing: list[str] | None = None):
		self.model = 'scripted-test-llm'
		self.fill = fill
		self.on_confirmation = on_confirmation
		self.missing_field_outcome = missing_field_outcome
		self.missing = missing or []
		self.calls = 0
		self.typed: list[str] = []
		self.saw_refusal = False

	@property
	def provider(self) -> str:
		return 'scripted'

	@property
	def name(self) -> str:
		return self.model

	@property
	def model_name(self) -> str:
		return self.model

	async def ainvoke(self, messages: list[Any], output_format: Any = None, **kwargs: Any) -> ChatInvokeCompletion:
		self.calls += 1
		state = _state(messages)
		history = '\n'.join(_text_of(m) for m in messages)
		if 'Refused to type' in history or 'Refused to select' in history:
			self.saw_refusal = True
		actions = self._decide(state)
		payload = {
			'thinking': 'scripted',
			'evaluation_previous_goal': 'scripted',
			'memory': f'call {self.calls}',
			'next_goal': 'scripted',
			'action': actions,
		}
		return ChatInvokeCompletion(completion=output_format.model_validate(payload), usage=None)

	def _done(self, outcome: str, notes: str, confirmation: str = '', missing: list[str] | None = None) -> list[dict]:
		data = {'outcome': outcome, 'notes': notes, 'confirmation': confirmation, 'captcha': 'none', 'missing': missing or []}
		return [{'done': {'success': outcome == 'submitted', 'data': data}}]

	def _decide(self, state: str) -> list[dict]:
		if self.on_confirmation in state:
			ref = re.search(r'ACME-\d+', state)
			return self._done('submitted', 'Submitted the form; confirmation shown.', ref.group(0) if ref else '')
		if self.saw_refusal:
			return self._done(self.missing_field_outcome, 'A required field asks for data that was not provided.', missing=self.missing)
		fields = []
		submit = None
		for m in _ELEMENT.finditer(state):
			index, tag, attrs = int(m.group(1)), m.group(2), m.group(3)
			name = _NAME.search(attrs)
			if tag == 'button' and submit is None:
				submit = index
			elif name and name.group(1) in self.fill:
				fields.append((index, self.fill[name.group(1)]))
		if not fields or submit is None:
			return self._done('not_found', 'No privacy form on this page.')
		actions: list[dict] = []
		for index, text in fields:
			self.typed.append(text)
			actions.append({'input': {'index': index, 'text': text}})
		actions.append({'click': {'index': submit}})
		return actions
