"""HTTP shapes. These mirror FillRequest / FillResult / FormOutcome and SearchRequest / SearchResult in
packages/contracts/src/index.ts exactly."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import AnyUrl, BaseModel, ConfigDict, Field, SecretStr, field_validator, model_serializer

# submitted: done, with evidence code checked (see agent.decide_outcome). unconfirmed: the run may have sent the form
# but the evidence is missing; never reported as done. unavailable: our side failed (browser, model, queue), not the site.
FormOutcome = Literal['submitted', 'unconfirmed', 'blocked', 'needs_id', 'captcha_failed', 'not_found', 'failed', 'unavailable']
OUTCOMES: tuple[FormOutcome, ...] = ('submitted', 'unconfirmed', 'blocked', 'needs_id', 'captcha_failed', 'not_found', 'failed', 'unavailable')

# form: find and submit the privacy request form. confirm: the page behind a "confirm your request" link from an email.
JobKind = Literal['form', 'confirm']

# What a required field or step asked for that the run was not given. Only the two id_* items are an ID demand; a date
# of birth, a phone number or a street address is missing data, never an identity document.
Missing = Literal['id_document', 'id_number', 'birth_date', 'birth_year', 'phone', 'street_address', 'postal_code', 'authorization_document', 'account', 'payment', 'other']
MISSING: tuple[Missing, ...] = ('id_document', 'id_number', 'birth_date', 'birth_year', 'phone', 'street_address', 'postal_code', 'authorization_document', 'account', 'payment', 'other')
ID_DEMANDS: frozenset[str] = frozenset({'id_document', 'id_number'})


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
	kind: JobKind = 'form'
	jobKey: str | None = Field(default=None, min_length=8, max_length=120, pattern=r'^[A-Za-z0-9_.:-]+$')
	"""One key per attempt at one request. A second call with the same key joins the running job or gets its stored
	result; it never starts the form again."""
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
	kind: JobKind = 'form'
	confirmation: str = ''
	"""What the confirmation page said, found word for word on the final page by code. Empty when nothing was found."""
	filled: list[str] = Field(default_factory=list)
	"""Keys of the values that were typed or selected, in order. Never the values themselves."""
	submitPressed: bool = False
	"""A button was pressed after the last value was typed: the form may have been sent, whatever the outcome says."""
	missing: list[Missing] = Field(default_factory=list)
	reason: str = ''
	"""A short fixed word for why the run ended as it did (see agent.decide_outcome), for the operator's list."""
	costUsd: float | None = None
	"""Model spend for this run in US dollars, as OpenRouter reported it. None when no cost was reported."""
	promptTokens: int = 0
	completionTokens: int = 0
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
	otherRecordClicks: int = 0
	"""Clicks the guard refused because they were inside the row or card of somebody other than the approved listing
	(app/seen.py `another_record`). They did not happen."""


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

	def names(self) -> tuple[str, str]:
		"""First and last name as they are searched. Without them, the first and the last word of the full name."""
		words = self.fullName.split()
		return (self.firstName or (words[0] if words else '')).strip(), (self.lastName or (words[-1] if len(words) > 1 else '')).strip()

	def search_name(self) -> str:
		"""What goes into a box for the whole name: first and last name, never a middle name. A site splits the box by
		itself and takes everything after the first word for the surname, and then finds nobody."""
		if self.firstName and self.lastName:
			return ' '.join(self.names())
		return self.fullName.strip()

	def as_values(self) -> dict[str, str | list[str]]:
		values = {**self.model_dump(), 'fullName': self.search_name()}
		return {k: v for k, v in values.items() if isinstance(v, str) and v.strip()}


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


# Why a search gave no answer, or how a check or a refusal was recognised when no sentence on the page said so.
# not_opened: no page was reached. timed_out / cut_off: it took too long. broke: our browser stopped with an error.
# no_model: only a model could have read the page, and there was none. no_answer: the page was read and says nothing we
# know as an answer. captcha_box: a CAPTCHA box is on it. no_link: people were listed, without a page of their own to
# open. check_form / page_title / http_status: that, and no sentence, showed what the page is.
Why = Literal['not_opened', 'timed_out', 'cut_off', 'broke', 'no_model', 'no_answer', 'captcha_box', 'no_link', 'check_form', 'page_title', 'http_status']


class SearchProof(BaseModel):
	"""What was searched, when, where the browser ended and what the page said: enough to check the outcome by hand."""

	startUrl: str
	finalUrl: str | None = None
	"""The web address on screen at the end. None when no page was reached."""
	pageTitle: str | None = None
	searchedName: str
	nameSent: bool
	"""The name was typed into the site's form or stood in the address opened. False: the site was never asked."""
	searchedPlace: str | None = None
	"""Only as far as the site was asked for it: typed into its form, or in the start address."""
	startedAt: int
	finishedAt: int
	"""Both epoch milliseconds."""
	answer: str | None = None
	"""The visible sentence that decided the outcome, word for word, or None when there was none."""
	httpStatus: int | None = None
	browser: str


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
	reason: str = ''
	"""Set when our side failed, not the site (`no_model_key`, `model_error`, `browser_error`): the caller must not
	count the search against the site."""
	costUsd: float | None = None
	promptTokens: int = 0
	completionTokens: int = 0
	why: Why | None = None
	proof: SearchProof | None = None

	@model_serializer(mode='wrap')
	def _without_empty_proof(self, handler: Any) -> dict[str, Any]:
		"""`proof` and `why` are optional in the contract, not nullable: left out when there is none."""
		out = handler(self)
		for key in ('proof', 'why'):
			if out.get(key) is None:
				out.pop(key, None)
		return out


# ───────────── POST /check ─────────────

CheckVerdict = Literal['works', 'unreadable', 'human_check', 'turned_away', 'our_error']
# Why, as a fixed word. our_error: bad_address, browser_error, network, abandoned. turned_away: refused. human_check:
# check_page. The rest are unreadable.
CheckReason = Literal['no_form', 'page_gone', 'server_error', 'not_reached', 'moved', 'timeout', 'check_page', 'refused', 'bad_address', 'browser_error', 'network', 'abandoned']


class CheckRequest(BaseModel):
	"""One look at a site's own public search page. Nothing else is accepted, and the address may not carry a query, so
	there is no place for anybody's details. Mirrors SiteVisitRequest in packages/contracts/src/site-check.ts."""

	model_config = ConfigDict(extra='forbid')

	url: str = Field(max_length=300)
	domains: list[str] = Field(min_length=1, max_length=10)
	timeoutSeconds: int = Field(default=120, ge=30, le=300)
	cloudCredentials: CloudCredentials | None = None

	@field_validator('url')
	@classmethod
	def _page_address(cls, v: str) -> str:
		if any(c in v for c in '?#{}@') or '%7b' in v.lower():
			raise ValueError('url must be the plain address of a public page')
		return _http_url(v)

	@field_validator('domains')
	@classmethod
	def _domains(cls, v: list[str]) -> list[str]:
		return [d.strip().lower() for d in v]


class CheckResult(BaseModel):
	result: CheckVerdict
	reason: CheckReason | None = None
	status: int | None = None
	"""The HTTP status of the page, when the browser says."""
	screenshot: str | None = None
	"""PNG, base64."""
	seconds: float
