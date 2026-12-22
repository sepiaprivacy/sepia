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


@dataclass(frozen=True)
class PageSeen:
	url: str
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
	details = [_norm(place.split(',')[0]) for place in picked.locations] + [_norm(r) for r in picked.relatives]
	if picked.age is not None:
		details.append(str(picked.age))
	details = [d for d in details if d]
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
