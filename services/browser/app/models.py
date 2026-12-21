"""HTTP shapes. These mirror FillRequest / FillResult / FormOutcome in packages/contracts/src/index.ts exactly."""

from __future__ import annotations

from typing import Literal

from pydantic import AnyUrl, BaseModel, ConfigDict, Field, field_validator

FormOutcome = Literal['submitted', 'blocked', 'needs_id', 'captcha_failed', 'not_found', 'failed']
OUTCOMES: tuple[FormOutcome, ...] = ('submitted', 'blocked', 'needs_id', 'captcha_failed', 'not_found', 'failed')


class FillRequest(BaseModel):
	model_config = ConfigDict(extra='ignore', populate_by_name=True)

	url: str
	values: dict[str, str | list[str]]
	goal: str
	model: str | None = None
	timeoutSeconds: int = Field(default=300, ge=30, le=900)

	@field_validator('url')
	@classmethod
	def _url(cls, v: str) -> str:
		parsed = AnyUrl(v)  # raises on anything that is not a URL, like zod's .url()
		if parsed.scheme not in ('http', 'https'):
			raise ValueError('url must be http(s)')
		return v


class FillResult(BaseModel):
	outcome: FormOutcome
	finalUrl: str | None
	screenshot: str | None
	notes: str
	steps: int
	model: str
	seconds: float
