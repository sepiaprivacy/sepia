"""Evidence code reads off the page itself: its text, whether the confirmation the model quoted is really there, and
whether a page opened from a confirmation link says the request is confirmed. The model's word alone decides nothing."""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

log = logging.getLogger('sepia.browser.evidence')

_PAGE_TEXT_MAX = 20_000
_QUOTE_MAX = 300
# Shorter than this a "confirmation" proves nothing ("OK", "Yes").
_QUOTE_MIN = 6

# The visible text of the page and of the frames it may read. Cross-origin frames are covered by the DOM tree below.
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


async def page_text(session: Any, deep: bool = False) -> str:
	"""Everything a person could read on the current page, best effort. Never raises. `deep` also reads Browser Use's
	DOM tree; only for after the agent has finished, because building it renumbers the elements the model clicks by."""
	if session is None:
		return ''
	parts: list[str] = []
	try:
		cdp = await asyncio.wait_for(session.get_or_create_cdp_session(), timeout=5)
		res = await asyncio.wait_for(
			cdp.cdp_client.send.Runtime.evaluate(params={'expression': _PAGE_TEXT_JS, 'returnByValue': True}, session_id=cdp.session_id),
			timeout=8,
		)
		parts.append(str(res.get('result', {}).get('value') or ''))
	except Exception:
		log.warning('could not read the page text', exc_info=True)
	if deep:
		try:
			# The tree Browser Use shows the model, which includes frames from other origins (a vendor's embedded form).
			state = await asyncio.wait_for(session.get_browser_state_summary(include_screenshot=False), timeout=10)
			parts.append(str(state.dom_state.llm_representation() or ''))
		except Exception:
			log.debug('could not read the DOM tree text', exc_info=True)
	return '\n'.join(p for p in parts if p)[:_PAGE_TEXT_MAX * 2]


def squash(text: str) -> str:
	"""Whitespace, case and curly quotes aside, the same text compares equal."""
	text = text.replace('’', "'").replace('‘', "'").replace('“', '"').replace('”', '"')
	return ' '.join(text.split()).casefold()


def quote_on_page(quote: str, text: str) -> bool:
	"""The quote appears on the page word for word (the same check the agent's email quotes get)."""
	q = squash(quote)
	return len(q) >= _QUOTE_MIN and q in squash(text)


# What a page says when a request was received or confirmed, and when a link no longer works. English only: a page in
# another language ends as unconfirmed, which is retried and listed, never reported as done.
_CONFIRMED = re.compile(
	r'\b(?:thank you|thanks for|confirmed|has been confirmed|is confirmed|confirmation (?:number|code|id)|verified|successfully|'
	r'request (?:has been |was |is )?(?:received|submitted|processed|completed|recorded)|we(?: have|\'ve)? received|'
	r'has been (?:received|submitted|processed|removed|deleted|completed)|opted[ -]out|opt[ -]out (?:request )?(?:is |was |has been )?(?:complete|received|processed|confirmed)|'
	r'removal (?:request )?(?:is |was |has been )?(?:complete|received|processed|confirmed)|check your (?:e-?mail|inbox)|reference (?:number|code|id))',
	re.I,
)
_EXPIRED = re.compile(
	r'\b(?:link (?:has |is )?(?:expired|invalid|no longer valid)|(?:has|is) expired|expired link|invalid (?:link|token|request)|no longer valid|'
	r'already (?:been )?(?:used|confirmed|verified)|page not found|404 not found|something went wrong|an error (?:has )?occurred)\b',
	re.I,
)


def confirmation_sentence(text: str) -> str:
	"""The line of the page that says the request was received or confirmed, or ''."""
	for line in (l.strip() for l in text.splitlines()):
		if line and _CONFIRMED.search(line):
			return ' '.join(line.split())[:_QUOTE_MAX]
	return ''


def link_expired(text: str) -> bool:
	"""The page says the link is no good (and does not also say the request is confirmed)."""
	return bool(_EXPIRED.search(text)) and not confirmation_sentence(text)


# Text the model wrote after reading an untrusted page is shown to the customer. A hostile page could plant "removal
# failed, call this number" or a link: addresses, email addresses and phone numbers are taken out before it is stored.
_URL = re.compile(r'\b(?:https?://|www\.)\S+', re.I)
_EMAIL = re.compile(r'[\w.+-]+@[\w-]+(?:\.[\w-]+)+')
_DOMAIN = re.compile(r'\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|us|info|biz|app|site|online|xyz|me|ly|link|click|top)\b(?:/\S*)?', re.I)
_PHONE = re.compile(r'(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\b\d{3}[\s.-])\d{3}[\s.-]\d{4}\b|\+\d{8,15}\b|\b\d{10,11}\b')


def clean(text: str, limit: int = _QUOTE_MAX) -> str:
	"""Page-derived text made safe to show: one line, no links, no email addresses, no phone numbers."""
	text = ' '.join(str(text or '').split())
	text = _URL.sub('[link removed]', text)
	text = _EMAIL.sub('[address removed]', text)
	text = _DOMAIN.sub('[link removed]', text)
	text = _PHONE.sub('[number removed]', text)
	return text[:limit]
