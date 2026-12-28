"""The steps of a form that provably went through, so that code can take them again for the next person without a model.

What is kept is about the form only: its pages as code read them (every field with its kind, label and whether it is required,
the buttons, a fingerprint of its words), which of our values went into which field BY THE VALUE'S NAME, the choices made, the
button, and what the success page said with everything that changes taken out. A typed value is never kept, and a form that
prints anything of the person is not kept at all.

  record.py     writes a recipe down while a model fills in a form
  replay.py     takes the steps again, and stops at the first thing it does not know
  form_page.py  reads a page into what is compared

The caller stores recipes (packages/db/src/playbook-recipes.ts) and sends them back. This service trusts none of them: a recipe
can only name fields, values this job was given anyway, and choices `choice_ok` allows."""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Annotated, Literal
from urllib.parse import unquote, urlparse

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from .choices import _NEUTRAL, allowed_choices
from .domains import registrable_domain
from .evidence import confirmation_sentence, quote_on_page, reads_as_confirmation, reads_as_failure, squash
from .places import STATE_NAMES

PAGES_MAX = 8
CONTROLS_MAX = 80
LABEL_MAX = 300

Label = Annotated[str, StringConstraints(max_length=LABEL_MAX)]
Hash = Annotated[str, StringConstraints(pattern=r'^[0-9a-f]{16}$')]
Kind = Literal['text', 'email', 'tel', 'number', 'date', 'url', 'password', 'file', 'other', 'textarea', 'select', 'checkbox', 'radio', 'widget', 'button', 'link']
TYPED = ('text', 'email', 'tel', 'number', 'date', 'url', 'textarea')
# Who the form was told is asking. Choices such as "I am the consumer" are true for the same one only.
Asker = Literal['person', 'self', 'agent', 'parent', 'representative']


class _Strict(BaseModel):
	model_config = ConfigDict(extra='forbid')


class RecipeControl(_Strict):
	"""One thing on the form a person can fill in or press. All of it has to be the same the next time."""

	kind: Kind
	label: Label = ''
	name: Annotated[str, StringConstraints(max_length=80)] = ''
	required: bool = False
	on: bool = False
	"""Ticked when the page is opened."""
	options: Hash | Literal['many'] | None = None
	chosen: Label | None = None
	"""What a dropdown that nobody touched says when the form is sent: empty while it only asks to choose. None: a step chose, or it is no dropdown."""


class RecipeStep(_Strict):
	"""Exactly one of `value`, `pick`, `tick`."""

	field: int = Field(ge=0, lt=CONTROLS_MAX)
	value: Annotated[str, StringConstraints(pattern=r'^[a-zA-Z]{2,30}$')] | None = None
	"""The NAME of the value that goes in (`email`), never the value."""
	pick: Label | None = None
	"""An option of a dropdown that says something about the request."""
	tick: bool | None = None

	@model_validator(mode='after')
	def _one(self) -> RecipeStep:
		if sum(x is not None for x in (self.value, self.pick, self.tick)) != 1:
			raise ValueError('a step does one thing')
		return self


class RecipePress(_Strict):
	kind: Literal['button', 'link']
	label: Annotated[str, StringConstraints(min_length=1, max_length=LABEL_MAX)]
	maybe: bool = False
	"""A cookie notice: pressed when it is there."""


class RecipePage(_Strict):
	"""One state of one form. A form that shows more fields after a choice is two of these."""

	domain: Annotated[str, StringConstraints(max_length=120)]
	path: Annotated[str, StringConstraints(max_length=200)]
	controls: list[RecipeControl] = Field(default_factory=list, max_length=CONTROLS_MAX)
	words: Hash | None = None
	"""Fingerprint of everything the form says. None: a button or link outside any form."""
	steps: list[RecipeStep] = Field(default_factory=list, max_length=CONTROLS_MAX)
	press: RecipePress | None = None

	@model_validator(mode='after')
	def _fields_exist(self) -> RecipePage:
		if any(s.field >= len(self.controls) for s in self.steps):
			raise ValueError('a step names a field that is not there')
		if self.words is None and (self.controls or self.steps or self.press is None):
			raise ValueError('a page without a form only has something to press')
		return self


class Recipe(_Strict):
	version: Literal[1] = 1
	asker: Asker
	pages: list[RecipePage] = Field(min_length=1, max_length=PAGES_MAX)
	success: Annotated[str, StringConstraints(min_length=8, max_length=LABEL_MAX)]
	"""The line that confirmed it, with `*` for what differs each time."""


class KnownRecipe(_Strict):
	id: str = Field(max_length=80)
	recipe: Recipe


# worked: every step was taken and the page said what it said before. stopped: something was not as it was, and the model went on
# from there. no_fit: the first page is not the one it knows. not_for_this: this person has no value for a field, or somebody else
# asks. in_the_way: a human check or a refusal. broke: our side.
RecipeEnd = Literal['worked', 'stopped', 'no_fit', 'not_for_this', 'in_the_way', 'broke']
RecipeWhy = Literal['form_changed', 'unknown_page', 'no_success', 'step_refused', 'slow']


class RecipeRun(BaseModel):
	"""What became of one recipe the caller sent."""

	id: str
	end: RecipeEnd
	why: RecipeWhy | None = None
	page: int | None = None
	"""Where it stopped, counted from 0."""


# ───────────── words ─────────────

_SUFFIX = re.compile(r"~,? (?:inc|llc|ltd|corp|co|plc|gmbh)\b\.?")


def plain(text: str, company: Iterable[str] = ()) -> str:
	"""A text as it is kept and compared: the company's own name is `~`, so that two companies with the same form of one provider
	read the same, and every number is `#`."""
	out = squash(text)
	for name in sorted({squash(n) for n in company if len(n.strip()) >= 3}, key=len, reverse=True):
		out = re.sub(rf'(?<!\w){re.escape(name)}(?!\w)', '~', out)
	return re.sub(r'\d+', '#', _SUFFIX.sub('~', out))


_ID = re.compile(r'^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$', re.I)


_NUMBERED = re.compile(r'(?:form|step|page|part|version|v)\d{1,2}', re.I)


def _token(part: str) -> bool:
	"""A part of an address or a name in the page's code that may differ each time, or stand for one person. The same rule as `tokenLike`
	in packages/core/src/playbook.ts."""
	if _ID.match(part) or re.search(r'^\d+$|\d{4,}|[%@=]', part) or len(re.findall(r'[a-z](?=\d)|\d(?=[a-z])', re.sub(r'[^a-z0-9]', '', part, flags=re.I), re.I)) >= 4:
		return True
	for w in re.split(r'[-_.]', part):
		if len(w) >= 5 and re.search(r'\d', w) and re.search(r'[a-z]', w, re.I) and not _NUMBERED.fullmatch(w):
			return True
		if len(w) >= 8 and re.fullmatch(r'[a-z]+', w, re.I) and len(re.findall(r'[aeiouy]', w, re.I)) / len(w) < 0.12:
			return True
		humps = [p for p in re.split(r'(?=[A-Z])', w) if p]
		if len(w) >= 12 and re.search(r'[a-z]', w) and len(humps) >= 5 and len(w) / len(humps) < 2.5:
			return True
	return False


def place_of(url: str, company: Iterable[str] = ()) -> tuple[str, str]:
	"""Where a page is: its domain, and its path with `*` for anything that looks like an id. Never the query."""
	path = '/'.join('*' if _token(p) else plain(p, company) for p in unquote(urlparse(url).path).split('/'))
	return registrable_domain(url), (path.rstrip('/') or '/')[:200]


def same_place(domain: str, path: str, url: str, company: Iterable[str] = ()) -> bool:
	"""Is the browser on the page a recipe means? A `*` stands for one part of the path."""
	here_domain, here = place_of(url, company)
	want, got = path.split('/'), here.split('/')
	return domain == here_domain and len(want) == len(got) and all(w in ('*', g) for w, g in zip(want, got))


def code_name(raw: str) -> str:
	"""The name a page's code gives a field, without what is made up for each visit."""
	return '' if _token(raw) else re.sub(r'\d+', '#', raw.strip().lower())[:80]


# ───────────── the person ─────────────

Values = dict[str, 'str | list[str]']
# Too general to say who somebody is, and in the words of many a form.
_NOT_TELLING = {'region', 'state', 'country', 'submitterRole', 'birthMonth', 'birthDay', 'agentName'}
_PEOPLE = {'fullName', 'firstName', 'lastName', 'name', 'relatives', 'otherNames'}
_NAMES = _PEOPLE | {'city', 'places'}
_PLACES = {'region', 'state', 'places'}


class Private:
	"""Everything this job knows of the person, to make sure that none of it is in a recipe."""

	def __init__(self, values: Values, identify: Values):
		self._whole: set[str] = set()
		self._words: set[str] = set()
		self._initials: set[str] = set()
		self._codes: set[str] = set()
		for key, value in [*values.items(), *identify.items()]:
			for v in value if isinstance(value, list) else [value]:
				if key in _PLACES:
					self._codes.update(c for c in re.findall(r'\b[A-Z]{2}\b', v) if c in STATE_NAMES)
				if key in _NOT_TELLING:
					continue
				text = squash(v)
				if len(text) >= 3 or key in _PEOPLE:
					self._whole.add(text)
				if key in _PEOPLE:
					# "Jo", "Al" and "Li" are names too. A letter in the middle is only one beside a name.
					words = re.findall(r'[^\W\d_]+', text)
					self._words.update(w for n, w in enumerate(words) if len(w) >= 2 or n in (0, len(words) - 1))
					self._initials.update(w for w in words[1:-1] if len(w) == 1)
				elif key in _NAMES:
					self._words.update(w for w in re.findall(r'[^\W\d_]+', text.split(',')[0]) if len(w) >= 3)
				if '@' in text:
					self._whole.add(text.split('@')[0])
		self._whole.discard('')

	def told_by(self, text: str) -> bool:
		text = squash(text)
		return any(re.search(rf'(?<!\w){re.escape(w)}(?!\w)', text) for w in self._whole | self._words)

	def is_state(self, part: str) -> bool:
		"""A part of an address that is the person's state."""
		return part.upper() in self._codes

	def without(self, text: str) -> str:
		"""The text with `*` for everything of the person, and for every state: the next one lives elsewhere."""
		for c in self._codes:
			text = re.sub(rf'\b{c}\b', '*', text)
		text = _STATE.sub('*', squash(text))
		for w in sorted(self._whole | self._words, key=len, reverse=True):
			text = re.sub(rf'(?<!\w){re.escape(w)}(?!\w)', '*', text)
		for w in self._initials:
			text = re.sub(rf'(?<=\* ){re.escape(w)}(?:\.|(?= \*))', '*', text)
		return text


def asker_of(values: Values) -> Asker:
	role = squash(str(values.get('submitterRole') or ''))
	if not role:
		return 'person'
	return 'agent' if 'agent' in role else 'parent' if 'parent' in role or 'guardian' in role else 'representative' if 'representative' in role else 'self'


# ───────────── which value, which choice ─────────────

_SAYS = {
	'email': re.compile(r'e-?mail', re.I),
	'first': re.compile(r'\b(?:first|given|fore) ?name|\bfname\b', re.I),
	'last': re.compile(r'\b(?:last|family|sur) ?name|\blname\b', re.I),
	'city': re.compile(r'\b(?:city|town)\b', re.I),
	'region': re.compile(r'\b(?:state|region|province)\b', re.I),
	'country': re.compile(r'\bcountry\b', re.I),
	'url': re.compile(r'\b(?:url|link|web ?(?:site|page))\b', re.I),
	'birth': re.compile(r'\b(?:birth\w*|dob|year|month|day)\b', re.I),
	'phone': re.compile(r'\b(?:phone|mobile|cell|telephone)\b', re.I),
}
_CLASS = {
	'email': 'email', 'otherEmails': 'email', 'agentEmail': 'email', 'firstName': 'first', 'lastName': 'last', 'city': 'city', 'region': 'region', 'state': 'region',
	'country': 'country', 'listingUrl': 'url', 'birthYear': 'birth', 'dateOfBirth': 'birth', 'dateOfBirthIso': 'birth', 'birthMonth': 'birth', 'birthDay': 'birth',
}


def key_for(keys: Iterable[str], label: str) -> str | None:
	"""Which of our values this field is for. Somebody called Austin who lives in Austin gives two, and then the label has to tell.
	None: it cannot be told, or the label says something else."""
	found = list(dict.fromkeys(keys))
	says = {c for c, pattern in _SAYS.items() if pattern.search(label)}
	if len(found) > 1 and set(found) <= {'email', 'agentEmail'}:
		found = ['agentEmail' if re.search(r'agent|representative|behalf', label, re.I) else 'email']
	if len(found) > 1 and says:
		found = [k for k in found if _CLASS.get(k) in says]
	if set(found) == {'fullName', 'firstName'}:
		found = ['fullName']
	if len(found) != 1 or (says and _CLASS.get(found[0]) not in says):
		return None
	return found[0]


def option_for(options: list[str], key: str, value: str) -> str | None:
	"""The one option that says this value, in any of the spellings a dropdown may use."""
	spelled = allowed_choices({key: value})
	found = [o for o in options if squash(o) in spelled]
	return found[0] if len(found) == 1 else None


# About the person or about one law: true for one and not for the next. packages/core/src/form-recipe.ts has the same list as a second lock.
_ABOUT_ONE = re.compile(
	r'\b(?:age|aged|born|birth\w*|minor|adult|teen\w*|child|children|parent|guardian|spouse|male|female|gender|sex|veteran|military|resid\w+|citizen\w*|liv(?:e|es|ed|ing)|located|state of|'
	r'years? old|legal age|thirteen|sixteen|eighteen|twenty\w*|(?:over|under|above|below) the age|'
	r'employees?|employment|applicant|patient|student|customer|client|subscriber|account|deceased|married|phone|social security|ssn|licen[cs]e|passport|'
	r'ccpa|cpra|gdpr|vcdpa|ctdpa|ucpa|tdpsa|privacy act|european?|eu|eea|uk|united states|usa|american|canad\w+)\b',
	re.I,
)
_STATE = re.compile(rf'\b(?:{"|".join(sorted(map(re.escape, STATE_NAMES.values()), key=len, reverse=True))})\b', re.I)
# As they stand on a page. "OK", "IN", "OR", "ME" and "HI" are words there more often than states.
_STATE_CODE = re.compile(rf'\b(?:{"|".join(c for c in STATE_NAMES if c not in ("OK", "IN", "OR", "ME", "HI", "ID"))})\b')
_AGREES = re.compile(r'\b(?:agree|consent|acknowledge|understand|confirm|certify|declare|attest|accept|affirm|swear)\b', re.I)
# What an agreement may be about: that what is said is true, the terms, and the request itself.
_AGREED = re.compile(
	r'\b(?:accura\w+|true|correct|perjury|terms|conditions|privacy (?:policy|notice|statement)|request\w*|delet\w*|eras\w*|remov\w*|opt(?:ing)?[ -]?out|the consumer|authori[sz]ed agent|authori[sz]ed to)\b', re.I
)
_OFFERS = re.compile(r'\b(?:marketing|newsletters?|offers?|promotion\w*|advertis\w*|deals?|mailing list|subscribe|updates|partners?|sell|sale|sold|selling|shar(?:e|es|ed|ing))\b', re.I)
_OPTS_OUT = re.compile(r"\b(?:opt(?:ing|ed)?[ -]?out|do not|don't|stop|unsubscribe|withdraw|revoke|object to|limit)\b", re.I)
_OPTS_IN = re.compile(r"\b(?:agree|consent|accept|receive|allow|permit|(?:not|don't)(?: \w+){0,4} opt(?:ing)?[ -]?out|opt(?:ing)?[ -]?in)\b", re.I)
_BARE = {'yes', 'no', 'other', 'none', 'n/a', 'not applicable', 'true', 'false', 'on', 'off'}


def about_one(text: str) -> bool:
	"""It says something of the person, or names a state."""
	text = ' '.join(text.replace('\u2019', "'").split())
	return bool(_ABOUT_ONE.search(text) or _STATE.search(text) or _STATE_CODE.search(text))


def _wanted(text: str) -> bool:
	"""It asks for offers, or for a sale or sharing to go on: nobody said yes to that for the next person."""
	return bool(_OFFERS.search(text)) and (not _OPTS_OUT.search(text) or bool(_OPTS_IN.search(text)))


def choice_ok(label: str, question: str = '') -> bool:
	"""May this choice be made again for somebody else? Only one about the request itself, or an ordinary agreement. Whoever may not say
	it truthfully is kept apart by `Recipe.asker`."""
	said = squash(f'{question} {label}').replace('\u2019', "'")
	own = squash(label).replace('\u2019', "'")
	if not own or len(own) > LABEL_MAX or re.search(r'\d', own) or about_one(f'{question} {label}') or _wanted(own) or _wanted(said):
		return False
	about = squash(question) if own in _BARE else own
	if _AGREES.search(said):
		return bool(_AGREED.search(said))
	return bool(about) and bool(_NEUTRAL.search(about))


_ASKS_TO_CHOOSE = re.compile(r'[-\u2013\u2014._*\s]*(?:(?:please )?(?:select|choose|pick)\b.*|(?:none|nothing) selected)?[-\u2013\u2014._*\s]*', re.I)


def only_asks(option: str) -> bool:
	"""An option of a dropdown that answers nothing yet: empty, "Choose", "- select one -"."""
	return bool(_ASKS_TO_CHOOSE.fullmatch(option)) and not _STATE.search(option) and not _STATE_CODE.search(option)


_SIDE = re.compile(r"\b(?:resid\w+|citizen\w*|minors?|adults?|european?|eu|eea|uk|united states|canad\w+)\b|\bi(?: am|'m)\b(?!.*\b(?:consumer|agent|representative|myself|individual)\b)", re.I)


def press_ok(label: str, beside: Iterable[str] = (), button: bool = True) -> bool:
	"""May code press this for somebody else? Not where the button, or one beside it, says who the person is or where they live."""
	if not squash(label) or squash(label) in _BARE or about_one(label) or (button and _wanted(squash(label))):
		return False
	return not any(_SIDE.search(b.replace('\u2019', "'")) or _STATE.search(b) or _STATE_CODE.search(b) for b in beside)


# Nothing of ours ever goes in here, whatever a recipe says.
_FORBIDDEN = re.compile(
	r'social security|\bssn\b|passport|driver|licen[cs]e|\bid (?:number|card|document)|national id|government|\bcard\b|\bcvv?c?\b|\biban\b|bank|password|passcode|upload|attach|captcha|human|robot',
	re.I,
)


def forbidden(c: RecipeControl) -> bool:
	return c.kind in ('password', 'file') or bool(_FORBIDDEN.search(f'{c.label} {re.sub(r"[_-]+", " ", c.name)}'))


def step_ok(step: RecipeStep, c: RecipeControl) -> bool:
	"""Does the step fit the field at all? Asked when a recipe is written down and again before it is used."""
	if forbidden(c):
		return False
	if step.value is not None:
		return c.kind in TYPED or c.kind == 'select'
	return c.kind == 'select' if step.pick is not None else c.kind in ('checkbox', 'radio')


# ───────────── what the success page says ─────────────

_WAITS = re.compile(r'\b(?:thank you|thanks for|check your (?:e-?mail|inbox)|(?:sent|emailed) you|verify your (?:e-?mail|request))\b', re.I)


def _lines(text: str) -> list[str]:
	return [line for line in (' '.join(raw.split()) for raw in text.splitlines()) if line]


def success_pattern(quote: str, after: str, before: str, private: Private, company: Iterable[str] = ()) -> str | None:
	"""The line that confirmed the request, fit to be looked for again. None when no line says so clearly enough to rely on."""
	q = squash(quote)
	near = [line for line in _lines(after) if q and (q in squash(line) or (len(line) > 12 and squash(line) in q))]
	sure = confirmation_sentence(after)
	for line in [*[n for n in near if reads_as_confirmation(n)], *([sure] if sure else []), *[n for n in near if _WAITS.search(n)]]:
		if reads_as_failure(line) or quote_on_page(line, before):
			continue
		text = private.without(line)
		text = re.sub(r'\S*(?:@|https?:|www\.)\S*|\S*\d\S*', '*', text)
		text = re.sub(r'\*(?:[\s,.]*\*)+', '*', plain(text, company))[:LABEL_MAX]
		words = re.findall(r'[^\W\d_]{2,}', text)
		if len(words) >= 3 and sum(map(len, words)) >= 12:
			return text
	return None


def success_line(pattern: str, text: str, before: str, company: Iterable[str] = ()) -> str | None:
	"""The line of this page that says what the success page said before, word for word as it stands there."""
	want = re.compile('.{1,200}'.join(re.escape(p) for p in pattern.split('*')))
	for line in _lines(text):
		if want.fullmatch(plain(line, company)) and not reads_as_failure(line) and not quote_on_page(line, before):
			return line
	return None
