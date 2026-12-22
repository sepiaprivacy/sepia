"""Read a people-search results page with plain code: every link that names the person, with the age, places and
relatives printed in the same card. Faster and far cheaper than having the model look at the page. When it finds
nothing it can be sure of, the caller lets the agent read the page as before."""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

from .guard import challenge_cleared
from .models import SearchRequest
from .prefill import STATE_NAMES, evaluate
from .search import CandidateReport, clean_candidates

log = logging.getLogger('sepia.browser.results')

# How long results may take to appear after the page has loaded.
_WAIT_SECONDS = 8.0

# For each link: the biggest box around it that is still one card (it holds no other listing's link), and its text.
_CARDS_JS = r"""
((first, last) => {
  const names = (s) => { const w = s.toLowerCase().split(/[^a-z']+/); return w.includes(first) && w.includes(last); };
  const page = location.href.split('#')[0].replace(/\/$/, '');
  const target = (a) => a.href.split('#')[0].replace(/\/$/, '');
  // A listing's link names the person, in its text or its address, or says it opens the details. Menus do neither.
  const opens = (a) => names(a.innerText || a.getAttribute('aria-label') || '') || names(decodeURIComponent(new URL(a.href).pathname))
    || /^\s*(view|open|see|show|get)\b|\b(details?|profile|report|full record)\s*$/i.test(a.innerText || a.getAttribute('aria-label') || '');
  const links = [...document.querySelectorAll('a[href]')].filter((a) => /^https?:/.test(a.href) && target(a) !== page && opens(a));
  const named = (box) => new Set(links.filter((a) => box.contains(a) && names(a.innerText || a.getAttribute('aria-label') || '')).map(target));
  const out = [], seen = new Set();
  for (const a of links) {
    if (seen.has(target(a)) || out.length >= 60) continue;
    let box = a, best = null;
    for (let i = 0; i < 8 && box && box !== document.body; i++, box = box.parentElement) {
      const text = box.innerText || '';
      // Autocomplete suggestions around a search box list names and places too: a card never holds a form field.
      if (text.length > 1500 || named(box).size > 1 || box.querySelector('input:not([type=hidden]), select, [role=listbox], [role=option]')) break;
      if (names(text)) best = text;
    }
    if (!best) continue;
    seen.add(target(a));
    out.push({href: a.href, text: best.slice(0, 1500)});
  }
  return out;
})
"""

_AGE = re.compile(r'\bage[ds]?\b[\s:]*(\d{2,3})\b|\b(\d{2,3})\s*(?:years? old|yrs? old|y/o)\b', re.I)
_BY_NAME = {name.lower(): code for code, name in STATE_NAMES.items()}
_PLACE = re.compile(r"\b([A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+){0,3}),\s*(" + '|'.join([*STATE_NAMES, *STATE_NAMES.values()]) + r')\b')
_RELATIVES = re.compile(r'(?:may be related to|related to|relatives?|family)\s*:?\s*([^\n]*(?:\n[^\n:]{3,60}){0,4})', re.I)
_PERSON = re.compile(r"[A-Z][A-Za-z'-]+(?: [A-Z][A-Za-z'.-]*){1,3}")


def parse_card(href: str, text: str, name: str) -> CandidateReport | None:
	"""One card, or None when it shows neither an age nor a place: a menu link or an ad, not a person."""
	m = _AGE.search(text)
	age = int(m.group(1) or m.group(2)) if m else None
	places: list[str] = []
	for city, state in _PLACE.findall(text):
		place = f'{city}, {_BY_NAME.get(state.lower(), state)}'
		if place not in places:
			places.append(place)
	if age is None and not places:
		return None
	first, last = name.lower().split()[0], name.lower().split()[-1]
	shown = next((n.strip() for n in _PERSON.findall(text) if n.lower().split()[0] == first and last in n.lower().split()), name)
	rel = _RELATIVES.search(text)
	relatives = [r for r in _PERSON.findall(rel.group(1)) if r.lower() != shown.lower()] if rel else []
	return CandidateReport(listing_url=href, name=shown, age=age, locations=places, relatives=list(dict.fromkeys(relatives)))


async def read_results(session: Any, req: SearchRequest) -> list[CandidateReport]:
	"""The listings on the current results page that name the person, people in the searched state first. Never raises."""
	words = req.inputs.fullName.lower().split()
	first, last = (req.inputs.firstName or words[0]).lower(), (req.inputs.lastName or words[-1]).lower()
	try:
		for _ in range(int(_WAIT_SECONDS)):
			if not await challenge_cleared(session):
				return []
			cards = await evaluate(session, f'({_CARDS_JS})({first!r}, {last!r})')
			found = [c for c in (parse_card(x['href'], x['text'], f'{first} {last}'.title()) for x in cards or []) if c]
			if found:
				state, city = (req.inputs.state or '').upper(), (req.inputs.city or '').lower()
				found.sort(key=lambda c: (not any(p.lower().startswith(f'{city},') for p in c.locations if city), not any(p.endswith(f', {state}') for p in c.locations if state)))
				url = str(await session.get_current_page_url() or req.url)
				return clean_candidates(found, url, req.domains, req.maxCandidates)
			await asyncio.sleep(1)
	except Exception:
		log.warning('could not read the results page in code; the agent will', exc_info=True)
	return []


__all__ = ['parse_card', 'read_results']
