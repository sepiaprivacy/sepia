"""What code saw on the pages of one form run, independent of what the model said.

A run that has to choose one record from a list of people reports the record it chose. The model was also handed the
facts of the record to look for, so its report alone proves nothing: it could repeat those facts back. These functions
check the report against the pages the browser was really on. The page text is other people's records: it is kept in
memory for the run only and never returned or logged.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import urljoin

from .models import PickedRecord

# Read after each action of a run that was given facts to recognise a record by.
SNAPSHOT_JS = r"""
(() => ({
  url: location.href,
  text: (document.body ? document.body.innerText : '').slice(0, 40000),
  hrefs: [...document.querySelectorAll('a[href]')].slice(0, 3000).map((a) => a.href),
}))()
"""

# How far from the name a record's other details may be printed and still count as the same record.
_BEFORE = 200
_AFTER = 800
_NOT_A_NAME = {'jr', 'sr', 'ii', 'iii', 'iv', 'mr', 'mrs', 'ms', 'dr'}


# A clicked block up to this size (normalized characters) is taken for one person's record, not for a whole list.
_RECORD_MAX = 500


@dataclass(frozen=True)
class PageSeen:
	url: str
	text: str
	hrefs: frozenset[str]


@dataclass(frozen=True)
class ClickedBlock:
	"""The smallest part of the page around a click that shows the surname looked for: a row or a card of a list."""

	page_url: str
	text: str
	hrefs: frozenset[str]


def _norm(text: str) -> str:
	return ' '.join(re.sub(r'[^a-z0-9]+', ' ', text.casefold()).split())


def url_key(url: str) -> str:
	"""Scheme, "www.", a fragment and a trailing slash do not make another address."""
	return re.sub(r'^https?://(www\.)?', '', url.strip().split('#')[0], flags=re.I).rstrip('/').casefold()


def page_seen(raw: object) -> PageSeen | None:
	if not isinstance(raw, dict):
		return None
	hrefs = raw.get('hrefs')
	return PageSeen(url=str(raw.get('url') or ''), text=str(raw.get('text') or ''), hrefs=frozenset(url_key(str(h)) for h in hrefs) if isinstance(hrefs, list) else frozenset())


def picked_on_page(picked: PickedRecord, pages: list[PageSeen]) -> bool:
	"""True when one page the run was on printed this record: its name with its age, places and relatives close by, and
	its link, if one was reported, among that page's links (or as that page's own address)."""
	name = _norm(picked.name)
	if not name:
		return False
	details = _details(picked)
	for page in pages:
		# The model may report the link as the page wrote it ("/person/1"): read it against the page's own address.
		link = url_key(urljoin(page.url, picked.url.strip())) if picked.url and picked.url.strip() else None
		if link and link not in page.hrefs and link != url_key(page.url):
			continue
		text = f' {_norm(page.text)} '
		at = text.find(f' {name} ')
		while at >= 0:
			near = text[max(0, at - _BEFORE) : at + len(name) + _AFTER] + ' '
			if all(f' {d} ' in near for d in details):
				return True
			at = text.find(f' {name} ', at + 1)
	return False


def surname_of(name: str) -> str | None:
	words = [w for w in _norm(name).split() if len(w) > 1 and w not in _NOT_A_NAME]
	return words[-1] if len(words) >= 2 else None


def clicked_block(node: object, surname: str, page_url: str) -> ClickedBlock | None:
	"""Walk up from a clicked element to the first ancestor whose text shows the surname. None when there is none: the
	click was not on anybody's record. `node` is Browser Use's DOM node (text and children are read, nothing else)."""
	for _ in range(15):
		if node is None:
			return None
		try:
			text = str(node.get_all_children_text())  # type: ignore[attr-defined]
		except Exception:
			return None
		if surname in _norm(text).split():
			return ClickedBlock(page_url=page_url, text=text[:4000], hrefs=frozenset(url_key(urljoin(page_url, h)) for h in _hrefs(node)))
		node = getattr(node, 'parent_node', None)
	return None


def _hrefs(node: object, budget: int = 400) -> list[str]:
	out: list[str] = []
	stack = [node]
	while stack and budget > 0:
		budget -= 1
		n = stack.pop()
		href = (getattr(n, 'attributes', None) or {}).get('href')
		if href:
			out.append(str(href))
		stack.extend(getattr(n, 'children_nodes', None) or [])
	return out


def clicked_another(picked: PickedRecord, blocks: list[ClickedBlock]) -> bool:
	"""True when the run clicked inside the record of somebody other than the one it reports: a block the size of one
	record that shows the surname but neither the reported record's link nor its name with its details. Clicks on a
	whole list (a "Submit" under it) or away from any record say nothing either way."""
	name = _norm(picked.name)
	details = _details(picked)
	for block in blocks:
		text = f' {_norm(block.text)} '
		if len(text) > _RECORD_MAX:
			continue
		if picked.url and picked.url.strip() and url_key(urljoin(block.page_url, picked.url.strip())) in block.hrefs:
			continue
		if f' {name} ' in text and all(f' {d} ' in text for d in details):
			continue
		return True
	return False


@dataclass(frozen=True)
class WantedRecord:
	"""The record a run may act on: the approved listing's own link and what the listing showed."""

	name: str
	link: str | None
	age: int | None
	cities: frozenset[str]


def wanted_record(identify: dict[str, str | list[str]], values: dict[str, str | list[str]]) -> WantedRecord | None:
	"""From the facts and values of a job. None when no name was given: then there is no record to watch for."""
	name = identify.get('name')
	if not isinstance(name, str) or surname_of(name) is None:
		return None
	link = values.get('listingUrl')
	age = identify.get('age')
	places = identify.get('places') or []
	return WantedRecord(
		name=name,
		link=url_key(link) if isinstance(link, str) and link.strip() else None,
		age=int(age) if isinstance(age, str) and age.strip().isdigit() else None,
		cities=frozenset(c for c in (_norm(str(p).split(',')[0]) for p in (places if isinstance(places, list) else [places])) if c),
	)


# An age as a record prints it: "Age 41", "Age: 41", "41 years old", "41 yrs".
_AGE = re.compile(r'\bage[ds]?\W{0,3}(\d{1,3})\b|\b(\d{1,3})\W{0,2}(?:years?\W{0,2}old|yrs?\b|y/?o\b)', re.I)
# A place as a record prints it: "Oakland, CA", "San Jose, CA 95112".
_PLACE = re.compile(r"\b([A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+){0,3}), ?[A-Z]{2}\b")


def another_record(block: ClickedBlock, want: WantedRecord) -> bool:
	"""True when a click is inside the record of somebody other than the person wanted, so it must not happen. Only a
	block the size of one record is judged: a whole list says nothing.

	The wanted record is the one that carries the listing's own link. Without the link, a block is read as a record
	only when it prints an age or a place ("Next page" is no record of a Ms Page). Such a record is another person's
	when it does not print the first name, prints an age more than a year from the listing's, or prints places of
	which none is the listing's. A block that shows none of this (a line "Remove Alice Lee?" above a button) is not
	refused: nothing on it contradicts the listing."""
	text = f' {_norm(block.text)} '
	if len(text) > _RECORD_MAX:
		return False
	if want.link and want.link in block.hrefs:
		return False
	words = [w for w in _norm(want.name).split() if len(w) > 1 and w not in _NOT_A_NAME]
	ages = [int(a or b) for a, b in _AGE.findall(block.text)]
	if words:
		# "John Smith, 36" and "John Smith Sr, 71": the number straight after the surname. Not "Smith, 12 Elm Street".
		after_name = re.compile(rf'\b{re.escape(words[-1])}(?:\s+(?:jr|sr|ii|iii|iv)\b\.?)?\s*,\s*(\d{{2,3}})\b(?![ \t]+[A-Za-z])', re.I)
		ages += [int(n) for n in after_name.findall(block.text)]
	cities = {_norm(c) for c in _PLACE.findall(block.text)}
	if not ages and not cities:
		return False
	if len(words) >= 2 and f' {words[0]} ' not in text:
		return True
	if want.age is not None and ages:
		return not any(abs(a - want.age) <= 1 for a in ages)
	return bool(want.cities) and bool(cities) and not (cities & want.cities)


def _details(picked: PickedRecord) -> list[str]:
	details = [_norm(place.split(',')[0]) for place in picked.locations] + [_norm(r) for r in picked.relatives]
	if picked.age is not None:
		details.append(str(picked.age))
	return [d for d in details if d]


def same_name_shown(name: str, pages: list[PageSeen]) -> int:
	"""How many people with this name a page of the run showed: the most lines on any one page that print the first
	and the last name. 2 or more: a list of namesakes (or the name said twice). 1 also when a page shows the surname
	without the first name beside it. 0 only when no page of the run showed the surname at all."""
	words = [w for w in _norm(name).split() if len(w) > 1 and w not in _NOT_A_NAME]
	if len(words) < 2:
		return 0
	first, last = words[0], words[-1]
	most = 0
	for page in pages:
		lines = [set(_norm(line).split()) for line in page.text.splitlines()]
		named = sum(1 for line in lines if first in line and last in line)
		most = max(most, named or int(any(last in line for line in lines)))
	return most
