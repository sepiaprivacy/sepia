"""What one job spent on the model, taken from OpenRouter's own usage figures, and whether the model answered at all.

Every run returns these, so the API can store dollars per run and stop a profile that is over its budget. A run also
has its own ceiling (BROWSER_MAX_COST_USD): a form that keeps a vision model busy without finishing is stopped. When
the provider reports no cost, the dollar ceiling cannot bite, so tokens have a ceiling too (BROWSER_MAX_TOKENS)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from browser_use.llm.openrouter.chat import ChatOpenRouter
from openai.types.chat.chat_completion import ChatCompletion


@dataclass
class Meter:
	"""Totals for one job. `cost_usd` stays None until the provider reports a cost: unknown is not zero."""

	ceiling_usd: float = 0.0
	ceiling_tokens: int = 0
	prompt_tokens: int = 0
	completion_tokens: int = 0
	cost_usd: float | None = None
	calls: int = 0
	errors: int = 0
	last_error: str = ''

	def add(self, prompt_tokens: int, completion_tokens: int, cost: float | None) -> None:
		self.calls += 1
		self.prompt_tokens += max(0, int(prompt_tokens or 0))
		self.completion_tokens += max(0, int(completion_tokens or 0))
		if cost is not None and cost >= 0:
			self.cost_usd = round((self.cost_usd or 0.0) + float(cost), 6)

	def failed(self, error: BaseException) -> None:
		self.errors += 1
		status = getattr(error, 'status_code', None)
		self.last_error = f'{type(error).__name__}{f" {status}" if status else ""}'

	@property
	def over_ceiling(self) -> bool:
		if self.ceiling_usd > 0 and (self.cost_usd or 0.0) >= self.ceiling_usd:
			return True
		# Tokens are counted whether or not a cost came with them: the stop that still works when cost is unknown.
		return self.ceiling_tokens > 0 and self.prompt_tokens + self.completion_tokens >= self.ceiling_tokens

	@property
	def provider_down(self) -> bool:
		"""The model never answered: our key, our credit or the provider, not the site."""
		return self.calls == 0 and self.errors > 0


def usage_cost(usage: Any) -> float | None:
	"""OpenRouter adds `cost` (US dollars) to the usage object. The OpenAI client keeps unknown fields as extras."""
	cost = getattr(usage, 'cost', None)
	if cost is None:
		cost = (getattr(usage, 'model_extra', None) or {}).get('cost')
	try:
		return float(cost) if cost is not None else None
	except (TypeError, ValueError):
		return None


@dataclass
class MeteredOpenRouter(ChatOpenRouter):
	"""ChatOpenRouter that adds each call's tokens and cost to the job's meter."""

	meter: Meter = field(default_factory=Meter)

	def _get_usage(self, response: ChatCompletion):  # type: ignore[override]
		usage = super()._get_usage(response)
		if response.usage is not None:
			self.meter.add(response.usage.prompt_tokens, response.usage.completion_tokens, usage_cost(response.usage))
		else:
			self.meter.add(0, 0, None)
		return usage

	async def ainvoke(self, messages: Any, output_format: Any = None, **kwargs: Any) -> Any:  # type: ignore[override]
		try:
			return await super().ainvoke(messages, output_format, **kwargs)
		except Exception as e:
			self.meter.failed(e)
			raise


def meter_of(llm: Any, ceiling_usd: float = 0.0, ceiling_tokens: int = 0) -> Meter:
	"""The meter a model carries, or a fresh one for a model that has none (tests, other clients)."""
	meter = getattr(llm, 'meter', None)
	if isinstance(meter, Meter):
		meter.ceiling_usd = ceiling_usd
		meter.ceiling_tokens = ceiling_tokens
		return meter
	return Meter(ceiling_usd=ceiling_usd, ceiling_tokens=ceiling_tokens)
