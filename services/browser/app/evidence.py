"""Evidence code reads off the page itself: its text, whether the confirmation the model quoted is really there, and
whether a page opened from a confirmation link says the request is confirmed. The model's word alone decides nothing."""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Iterable
from typing import Any

log = logging.getLogger('sepia.browser.evidence')

_PAGE_TEXT_MAX = 20_000
_QUOTE_MAX = 300
# Shorter than this a "confirmation" proves nothing ("OK", "Yes").
_QUOTE_MIN = 6

# The visible text of one document and of the frames it may read. Visible text only: never an attribute, a
# placeholder or the value of a field, which a page carries from the moment we typed into it.
_PAGE_TEXT_JS = r"""
(() => {
  const parts = [];
  const read = (doc, depth) => {
    try { if (doc && doc.body) parts.push(doc.body.innerText || ''); } catch (_) {}
    if (depth > 3) return;
    try { for (const f of doc.querySelectorAll('iframe')) { try { read(f.contentDocument, depth + 1); } catch (_) {} } } catch (_) {}
  };
  read(document, 0);
  return parts.join('\n').slice(0, 20000);
})()
"""
# Frames from another origin (a privacy vendor's embedded form) read at most.
_FRAMES_MAX = 8


async def _visible_text(cdp: Any) -> str:
	res = await asyncio.wait_for(
		cdp.cdp_client.send.Runtime.evaluate(params={'expression': _PAGE_TEXT_JS, 'returnByValue': True}, session_id=cdp.session_id),
		timeout=8,
	)
	return str(res.get('result', {}).get('value') or '')


async def page_text(session: Any) -> str:
	"""Everything a person could read on the current page, best effort. Never raises.

	The same reading is taken before a button press and at the end of a job, so "new since the press" compares like
	with like. Frames from another origin live in their own process: each is asked for its visible text the same way.
	Nothing here builds Browser Use's DOM tree (that would renumber the elements the model clicks by, and the tree
	holds attributes and typed values, which are not what the page says)."""
	if session is None:
		return ''
	parts: list[str] = []
	try:
		parts.append(await _visible_text(await asyncio.wait_for(session.get_or_create_cdp_session(), timeout=5)))
	except Exception:
		log.warning('could not read the page text', exc_info=True)
	try:
		frames = await asyncio.wait_for(session._cdp_get_all_pages(include_pages=False, include_iframes=True), timeout=5)
		for frame in frames[:_FRAMES_MAX]:
			try:
				cdp = await asyncio.wait_for(session.get_or_create_cdp_session(frame['targetId'], focus=False), timeout=5)
				parts.append(await _visible_text(cdp))
			except Exception:
				log.debug('could not read a frame', exc_info=True)
	except Exception:
		log.debug('could not list the frames', exc_info=True)
	return '\n'.join(p for p in parts if p)[:_PAGE_TEXT_MAX * 2]


def squash(text: str) -> str:
	"""Whitespace, case and curly quotes aside, the same text compares equal."""
	text = text.replace('’', "'").replace('‘', "'").replace('“', '"').replace('”', '"')
	return ' '.join(text.split()).casefold()


def quote_on_page(quote: str, text: str) -> bool:
	"""The quote appears on the page word for word (the same check the agent's email quotes get)."""
	q = squash(quote)
	return len(q) >= _QUOTE_MIN and q in squash(text)


def quote_in_values(quote: str, values: Iterable[str]) -> bool:
	"""The quote says nothing the run was not given: it is one of the supplied values, or a piece of one (the name
	we typed, the reference inside our own request text). That is our input coming back, not a confirmation."""
	q = squash(quote)
	return bool(q) and any(q in squash(v) for v in values if v.strip())


# A sentence that says the request itself was confirmed, received, completed or opted out. Deliberately narrow, because
# code alone acts on it: "thank you", a bare "verified" in a footer, "check your email" or a "reference number" say
# nothing about a request and are left to the model path, where the quote must still be on the page. English only: a
# page in another language ends as unconfirmed, which is retried and listed, never reported as done.
_DONE = r'(?:confirmed|received|submitted|processed|completed|complete|recorded|verified|accepted)'
_CONFIRMED = re.compile(
	r'\b(?:'
	rf'(?:request|opt[ -]?out|removal|deletion|suppression|submission|e-?mail(?: address)?) (?:has|have|was|is)(?: (?:already|now|been|successfully))* {_DONE}'
	rf'|we(?: have|\'ve)? (?:already |successfully )*received your (?:\w+ )?(?:request|opt[ -]?out|submission)'
	r'|you (?:have|are|were)(?: (?:already|now|been|successfully))* opted[ -]out'
	r'|(?:record|listing|profile|information|data) (?:has|have)(?: (?:already|now|been|successfully))* (?:removed|deleted|suppressed)'
	r')\b',
	re.I,
)
# Words that turn a sentence into bad news ("has not been confirmed", "could not be received").
_NEGATED = re.compile(r"\bnot\b|n't\b|\bno longer\b|\bunable\b|\bcannot\b|\bfail(?:ed|ure)?\b|\bexpired\b|\binvalid\b|\berrors?\b|\bunsuccessful", re.I)
# The page says the link is dead or the site broke. Bad news wins: nothing else on such a page makes it a confirmation.
_DEAD = re.compile(
	r'\b(?:link (?:has |is )?(?:expired|invalid|no longer valid)|(?:has|is) expired|expired link|invalid (?:link|token|request)|no longer valid|'
	r'already (?:been )?used|page not found|404 not found|something went wrong|an error (?:has )?occurred)\b',
	re.I,
)
# What a quote the model offers as a confirmation must not itself say.
_FAILURE = re.compile(
	r"\b(?:errors?|invalid|failed|failure|unable|could not|couldn't|cannot|can't|expired|try again|is required|are required|"
	r"not (?:been )?(?:submitted|received|confirmed|processed|completed|sent|verified))\b",
	re.I,
)


def confirmation_sentence(text: str) -> str:
	"""The line of the page that says the request was received or confirmed, or ''. A line that also holds a negation
	or a failure word is never one."""
	for line in (raw.strip() for raw in text.splitlines()):
		if line and _CONFIRMED.search(line) and not _NEGATED.search(line):
			return ' '.join(line.split())[:_QUOTE_MAX]
	return ''


def link_expired(text: str) -> bool:
	"""The page says the link is no good, or that something broke. True whatever else the page says: a thank-you in
	the footer of an "expired" page confirms nothing."""
	return bool(_DEAD.search(text))


def bad_news(text: str) -> str:
	"""The line of the page that says the link is no good, or ''."""
	return next((' '.join(line.split())[:_QUOTE_MAX] for line in text.splitlines() if _DEAD.search(line)), '')


def reads_as_failure(quote: str) -> bool:
	"""The quote is an error message, not a confirmation."""
	return bool(_FAILURE.search(quote))


# Wider than _CONFIRMED, and only ever applied to the one sentence the model picked as the confirmation, never to
# every line of a page. Not "thank you" and not a bare "verified": a footer says those on any page.
_POSITIVE = re.compile(r"\b(?:success|successful|successfully|all set|completed?|confirmed|opted[ -]?out|unsubscribed|removed|deleted|received|submitted|processed)\b", re.I)


def reads_as_confirmation(quote: str) -> bool:
	"""The sentence itself says something was done, with no negation in it."""
	return bool(_CONFIRMED.search(quote) or _POSITIVE.search(quote)) and not _NEGATED.search(quote)


# Text the model wrote after reading an untrusted page is shown to the customer. A hostile page could plant "removal
# failed, call this number" or a link: addresses, email addresses and phone numbers are taken out before it is stored.
_URL = re.compile(r'\b(?:https?://|www\.)\S+', re.I)
_EMAIL = re.compile(r'[\w.+-]+@[\w-]+(?:\.[\w-]+)+')
_DOMAIN = re.compile(r'\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|us|info|biz|app|site|online|xyz|me|ly|link|click|top)\b(?:/\S*)?', re.I)
_PHONE = re.compile(r'(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\b\d{3}[\s.-])\d{3}[\s.-]\d{4}\b|\+\d{8,15}\b|\b\d{10,11}\b')
# A bare run of ten or eleven digits is a phone number unless the words just before it say it is a reference.
_REFERENCE_WORD = re.compile(r'(?:reference|ref|confirmation|case|ticket|request|tracking|submission)\s*(?:number|no|num|id|code)?\s*\.?\s*[:#]?\s*(?:is\s*:?\s*)?$', re.I)


def _phone_or_reference(m: re.Match[str]) -> str:
	found = m.group(0)
	if not found.isdigit():
		return '[number removed]'
	whole = m.string.strip() == found
	return found if whole or _REFERENCE_WORD.search(m.string[max(0, m.start() - 40):m.start()]) else '[number removed]'


def clean(text: str, limit: int = _QUOTE_MAX) -> str:
	"""Page-derived text made safe to show: one line, no links, no email addresses, no phone numbers. A reference
	number survives: digits with letters or dashes always, a bare run of digits when the page calls it a reference or
	when it is all the page quoted."""
	text = ' '.join(str(text or '').split())
	text = _URL.sub('[link removed]', text)
	text = _EMAIL.sub('[address removed]', text)
	text = _DOMAIN.sub('[link removed]', text)
	text = _PHONE.sub(_phone_or_reference, text)
	return text[:limit]
