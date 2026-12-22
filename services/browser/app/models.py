"""HTTP shapes. These mirror FillRequest / FillResult / FormOutcome and SearchRequest / SearchResult in
packages/contracts/src/index.ts exactly."""

from __future__ import annotations

from typing import Literal

from pydantic import AnyUrl, BaseModel, ConfigDict, Field, SecretStr, field_validator

FormOutcome = Literal['submitted', 'blocked', 'needs_id', 'captcha_failed', 'not_found', 'failed']
OUTCOMES: tuple[FormOutcome, ...] = ('submitted', 'blocked', 'needs_id', 'captcha_failed', 'not_found', 'failed')


def _http_url(v: str) -> str:
	parsed = AnyUrl(v)  # raises on anything that is not a URL, like zod's .url()
	if parsed.scheme not in ('http', 'https'):
		raise ValueError('url must be http(s)')
	return v


class CloudCredentials(BaseModel):
	"""Expiring AWS credentials for the cloud browser, sent with a job so this service holds no key. Never logged."""

	accessKeyId: SecretStr
	secretAccessKey: SecretStr
	sessionToken: SecretStr


class FillRequest(BaseModel):
	model_config = ConfigDict(extra='ignore', populate_by_name=True)

	url: str
	values: dict[str, str | list[str]]
	goal: str
	model: str | None = None
	cloudCredentials: CloudCredentials | None = None
	timeoutSeconds: int = Field(default=300, ge=30, le=900)
	identify: dict[str, str | list[str]] = Field(default_factory=dict)
	"""Facts for recognising the right record in a list. Read-only: never typed (the guard allows only `values`)."""

	@field_validator('url')
	@classmethod
	def _url(cls, v: str) -> str:
		return _http_url(v)


class PickedRecord(BaseModel):
	"""The record a run chose from a list, as the model reported it. This service says whether a page of the run printed
	such a record (`FillResult.pickedOnPage`); the caller checks that it is the approved listing."""

	url: str | None = None
	name: str
	age: int | None = None
	locations: list[str] = Field(default_factory=list)
	relatives: list[str] = Field(default_factory=list)


class FillResult(BaseModel):
	outcome: FormOutcome
	finalUrl: str | None
	screenshot: str | None
	notes: str
	steps: int
	model: str
	seconds: float
	picked: PickedRecord | None = None
	fitting: int = 0
	typedKeys: list[str] = Field(default_factory=list)
	"""Keys of `values` the run really typed into a page. Seen by the typing guard, not reported by the model."""
	pickedOnPage: bool = False
	"""`picked` was printed, with the details reported for it, on a page the run was on, and no click of the run was
	inside another person's record (app/seen.py)."""
	sameNameShown: int | None = None
	"""People with the `identify` name on one page of the run: 0 the surname was on no page, 2 or more a list of
	namesakes. None when it is not known: no facts were given, or a page of the run could not be read."""


# ───────────── POST /search ─────────────

SearchOutcome = Literal['found', 'none', 'blocked', 'captcha_failed', 'failed']


class SearchInputs(BaseModel):
	"""The only values the search agent may type."""

	model_config = ConfigDict(extra='forbid')

	fullName: str = Field(min_length=2, max_length=120)
	firstName: str | None = Field(default=None, max_length=60)
	lastName: str | None = Field(default=None, max_length=60)
	city: str | None = Field(default=None, max_length=80)
	state: str | None = Field(default=None, max_length=40)
	age: str | None = Field(default=None, max_length=10)
	phone: str | None = Field(default=None, max_length=40)

	def as_values(self) -> dict[str, str | list[str]]:
		return {k: v for k, v in self.model_dump().items() if isinstance(v, str) and v.strip()}


class SearchRequest(BaseModel):
	model_config = ConfigDict(extra='ignore')

	url: str
	domains: list[str] = Field(min_length=1, max_length=10)
	inputs: SearchInputs
	maxCandidates: int = Field(default=5, ge=1, le=40)
	maxScreenshots: int = Field(default=10, ge=0, le=10)
	"""How many of the first candidates get their own page opened for a screenshot."""
	readUrls: list[str] = Field(default_factory=list, max_length=10)
	"""Instead of searching: open these listing pages of the site and return their text and a screenshot. No model."""
	model: str | None = None
	cloudCredentials: CloudCredentials | None = None
	timeoutSeconds: int = Field(default=240, ge=30, le=600)
	useAi: bool = True
	"""False: plain code only. No model is called, whatever happens; a page code cannot read ends as `failed`."""

	@field_validator('url')
	@classmethod
	def _url(cls, v: str) -> str:
		return _http_url(v)

	@field_validator('domains')
	@classmethod
	def _domains(cls, v: list[str]) -> list[str]:
		out = []
		for d in v:
			d = d.strip().lower()
			if len(d) < 3 or any(ch in d for ch in '/:*@ ') or d.startswith('.') or d.endswith('.'):
				raise ValueError(f'bad domain {d!r}')
			out.append(d)
		return out


class SearchCandidate(BaseModel):
	listingUrl: str
	name: str
	age: int | None
	locations: list[str]
	relatives: list[str]
	phones: list[str]
	screenshot: str | None


class ListingPage(BaseModel):
	url: str
	finalUrl: str | None = None
	"""Where the browser ended after opening `url`. Another address means the site sent it elsewhere."""
	text: str
	screenshot: str | None


class SearchResult(BaseModel):
	outcome: SearchOutcome
	candidates: list[SearchCandidate]
	finalUrl: str | None
	screenshot: str | None
	notes: str
	steps: int
	model: str
	seconds: float
	pages: list[ListingPage] = Field(default_factory=list)
