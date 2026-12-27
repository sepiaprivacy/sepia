"""Read a people-search results page with plain code: every link that names the person, with the age, places and
relatives printed in the same card. Faster and far cheaper than having the model look at the page. When it finds
nothing it can be sure of, the caller lets the agent read the page as before.

A card is kept only when it prints the searched name as a person's name (in its link or heading). A relative's card
that lists the person, or an address on a street with their surname, is somebody else's record: it is dropped, never
filed under the searched name."""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

from .answer import human_check_page
from .guard import challenge_cleared
from .models import SearchRequest
from .prefill import STATE_NAMES, evaluate
from .search import CandidateReport, clean_candidates

log = logging.getLogger('sepia.browser.results')

# How long results may take to appear after the page has loaded.
_WAIT_SECONDS = 8.0

# For each link: the biggest box around it that is still one card, its text, and the link's own text. A box that holds
# a second listing link, a second age or a second "View details" button is two people, so growing stops before it.
_CARDS_JS = r"""
((first, last) => {
  const lastParts = last.split(/[^a-z']+/).filter(Boolean);
  const names = (s) => { const w = s.toLowerCase().split(/[^a-z']+/); return w.includes(first) && lastParts.every((p) => w.includes(p)); };
  const label = (a) => (a.innerText || a.getAttribute('aria-label') || '').trim();
  const page = location.href.split('#')[0].replace(/\/$/, '');
  const target = (a) => a.href.split('#')[0].replace(/\/$/, '');
  const VIEW = /^\s*(view|open|see|show|get)\b|\b(details?|profile|report|full record)\s*$/i;
  const AGE = /\bage[ds]?\b[\s:]*\d{2,3}\b|\b\d{2,3}\s*(?:years? old|yrs? old|y\/o)\b/gi;
  // A listing's link names the person, in its text or its address, or says it opens the details. Menus do neither.
  const opens = (a) => names(label(a)) || names(decodeURIComponent(new URL(a.href).pathname)) || VIEW.test(label(a));
  const links = [...document.querySelectorAll('a[href]')].filter((a) => /^https?:/.test(a.href) && target(a) !== page && opens(a));
  const named = (box) => new Set(links.filter((a) => box.contains(a) && names(label(a))).map(target));
  // Two buttons with the same words ("View Details", "View Details") that lead to different pages are two cards.
  const buttons = (box) => {
    const seen = new Map();
    for (const a of links) if (box.contains(a) && VIEW.test(label(a)) && !names(label(a))) seen.set(label(a).toLowerCase(), (seen.get(label(a).toLowerCase()) || new Set()).add(target(a)));
    return Math.max(0, ...[...seen.values()].map((s) => s.size));
  };
  const out = [], seen = new Set();
  for (const a of links) {
    if (seen.has(target(a)) || out.length >= 60) continue;
    let box = a, best = null;
    for (let i = 0; i < 8 && box && box !== document.body; i++, box = box.parentElement) {
      const text = box.innerText || '';
      // Autocomplete suggestions around a search box list names and places too: a card never holds a form field.
      if (text.length > 1500 || named(box).size > 1 || buttons(box) > 1 || (text.match(AGE) || []).length > 1 || box.querySelector('input:not([type=hidden]), select, [role=listbox], [role=option]')) break;
      if (names(text)) best = text;
    }
    if (!best) continue;
    seen.add(target(a));
    out.push({href: a.href, text: best.slice(0, 1500), link: label(a).slice(0, 200)});
  }
  return out;
})
"""

_AGE = re.compile(r'\bage[ds]?\b[\s:]*(\d{2,3})\b|\b(\d{2,3})\s*(?:years? old|yrs? old|y/o)\b', re.I)
_BY_NAME = {name.lower(): code for code, name in STATE_NAMES.items()}
_PLACE = re.compile(r"\b([A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+){0,3}),\s*(" + '|'.join([*STATE_NAMES, *STATE_NAMES.values()]) + r')\b')
_RELATIVES = re.compile(r'(?:may be related to|related to|relatives?|associates?|family)\s*:?\s*([^\n]*(?:\n[^\n:]{3,60}){0,4})', re.I)
# A button's label right after the relatives ("View Details") has the shape of a name.
_BUTTON = re.compile(r'^(?:view|see|show|open|get)\b|\b(?:details|report|profile|records?)$', re.I)
_PERSON = re.compile(r"[A-Z][A-Za-z'-]+(?: [A-Z][A-Za-z'.-]*){1,3}")
# Words that join two people or start a sentence: never a middle name.
_NOT_A_NAME = r'(?!(?:and|or|of|the|to|is|in|at|on|for|with|aka|age|aged|related|lives|lived|from|born)\b)'
_MIDDLE = r"(?:[ \t]+" + _NOT_A_NAME + r"[A-Za-z][A-Za-z.'-]*){0,2}"
_GENERATION = r'(?:,?[ \t]+(?:Jr|Sr|II|III|IV)\b\.?)?'
# "John Williams, Smith Rd": the surname followed by a street word is an address, not a person.
_STREET = r'(?:rd|road|st|street|ave|avenue|blvd|boulevard|dr|drive|ln|lane|ct|court|pl|place|way|hwy|highway|pkwy|parkway|ter|terrace|cir|circle|trl|trail)'
_EDGE = r"(?![\w'-])"


def printed_name(text: str, first: str, last: str) -> str | None:
	"""The searched person's name exactly as this text prints it, or None when the text does not name them: the first
	name, at most two middle names or initials and the surname together on one line ("John B Smith-Jones Jr"), or the
	last name first ("SMITH, JOHN B"). Both words merely appearing somewhere (a relative, a street) is not a name."""
	f = re.escape(first.strip())
	surname = r'[ \t-]+'.join(re.escape(p) for p in re.split(r'[\s-]+', last.strip()) if p)
	if not f or not surname:
		return None
	forward = re.compile(r"(?<![\w'-])" + f + _MIDDLE + r'[ \t]+' + surname + _GENERATION + _EDGE + r'(?![ \t]+' + _STREET + r'\b)', re.I)
	reverse = re.compile(r"(?<![\w'-])" + surname + r',[ \t]*' + f + _MIDDLE + _EDGE, re.I)
	m = forward.search(text) or reverse.search(text)
	return m.group(0).strip() if m else None


def parse_card(href: str, text: str, name: str, link: str = '') -> CandidateReport | None:
	"""`card` for a searched "First Last" (the first word is the first name, the rest the surname)."""
	first, _, last = name.strip().partition(' ')
	return card(href, text, first, last, link)


def card(href: str, text: str, first: str, last: str, link: str = '') -> CandidateReport | None:
	"""One card, or None when it is not this person's: it shows neither an age nor a place (a menu link, an ad), or it
	does not print their name as a name. The searched name is never filled in for a card that does not show it."""
	rel = _RELATIVES.search(text)
	# What the card says about its own person: everything but the relatives it lists.
	own = text[: rel.start()] + '\n' + text[rel.end() :] if rel else text
	shown = printed_name(link, first, last) or printed_name(own, first, last)
	if not shown:
		return None
	ages = list(dict.fromkeys(int(a or b) for a, b in _AGE.findall(own)))
	if len(ages) > 1:
		return None  # two people's details in one box: better no card than a mixed one
	age = ages[0] if ages else None
	places: list[str] = []
	for city, state in _PLACE.findall(own):
		place = f'{city}, {_BY_NAME.get(state.lower(), state)}'
		if place not in places:
			places.append(place)
	if age is None and not places:
		return None
	relatives = [r for r in _PERSON.findall(rel.group(1)) if r.lower() != shown.lower() and not _BUTTON.search(r)] if rel else []
	return CandidateReport(listing_url=href, name=shown, age=age, locations=places, relatives=list(dict.fromkeys(relatives)))


async def read_results(session: Any, req: SearchRequest) -> list[CandidateReport]:
	"""The listings on the current results page that name the person, people in the searched state first. Never raises."""
	first, last = (n.lower() for n in req.inputs.names())
	try:
		for _ in range(int(_WAIT_SECONDS)):
			# Only a page that is a human check stops the reading: a widget beside the results does not.
			if not await challenge_cleared(session, present=human_check_page):
				return []
			cards = await evaluate(session, f'({_CARDS_JS})({first!r}, {last!r})')
			found = [c for c in (card(x['href'], x['text'], first, last, x.get('link', '')) for x in cards or []) if c]
			if found:
				state, city = (req.inputs.state or '').upper(), (req.inputs.city or '').lower()
				found.sort(key=lambda c: (not any(p.lower().startswith(f'{city},') for p in c.locations if city), not any(p.endswith(f', {state}') for p in c.locations if state)))
				url = str(await session.get_current_page_url() or req.url)
				return clean_candidates(found, url, req.domains, req.maxCandidates)
			await asyncio.sleep(1)
	except Exception:
		log.warning('could not read the results page in code; the agent will', exc_info=True)
	return []


__all__ = ['parse_card', 'printed_name', 'read_results']
