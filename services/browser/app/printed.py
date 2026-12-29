"""What the pages of a search really printed, so that a model's report can be held against it.

A model reads a results page that code cannot. What it reports becomes evidence about a person, so nothing counts because a
model said it: a listing needs an address that was a link on a page the search was on (or that page itself), and its name,
age, places, relatives and phones must stand in the same card, row or page as that link. The rest is dropped."""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urljoin

from .answer import _norm
from .places import STATE_NAMES
from .prefill import evaluate
from .results import NOT_A_LISTING_JS, card, printed_name
from .search import CandidateReport

log = logging.getLogger('sepia.browser.printed')

_PAGES_MAX = 12

# For each link: the text of the card or row it stands in, and the visible text of the whole page (for a listing's own
# page). A card ends where its box stands beside another of the same kind with a link to somewhere else: that is the list.
_LINKS_JS = r"""
(() => {
  NOT_A_LISTING
  const clean = (u) => u.split('#')[0].replace(/\/$/, '');
  const real = (a) => /^https?:/.test(a.href);
  const kind = (el) => el.tagName + '|' + (el.getAttribute('class') || '');
  const leads = (el, to) => [...el.querySelectorAll('a[href]'), ...(el.matches('a[href]') ? [el] : [])].some((a) => real(a) && clean(a.href) !== to);
  const listed = (box, to) => [...box.parentElement.children].some((s) => s !== box && kind(s) === kind(box) && leads(s, to));
  const out = [], seen = new Set();
  for (const a of [...document.querySelectorAll('a[href]')].filter(real).slice(0, 600)) {
    if (ad(a) || kin(a)) continue;
    const to = clean(a.href);
    if (seen.has(to)) continue;
    seen.add(to);
    let box = a, text = a.innerText || a.getAttribute('aria-label') || '';
    while (box.parentElement && !/^(BODY|MAIN|NAV|ASIDE|TBODY|TABLE|UL|OL)$/.test(box.parentElement.tagName) && !listed(box, to)) {
      box = box.parentElement;
      const now = box.innerText || '';
      if (now.length > 3000) break;
      text = now;
    }
    out.push({href: a.href, text, label: (a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 200)});
  }
  return {url: location.href, text: ((document.body && document.body.innerText) || '').slice(0, 20000), links: out};
})()
""".replace('NOT_A_LISTING', NOT_A_LISTING_JS)


@dataclass(frozen=True)
class PrintedPage:
	url: str
	text: str
	links: tuple[tuple[str, str, str], ...]
	"""Address, the text of the card or row it stands in, and the link's own words."""


async def printed_page(session: Any) -> PrintedPage | None:
	"""The page the browser is on. Never raises: a page that cannot be read printed nothing we can show."""
	try:
		raw = await evaluate(session, _LINKS_JS)
		return PrintedPage(str(raw['url']), str(raw['text']), tuple((str(x['href']), str(x['text']), str(x['label'])) for x in raw['links']))
	except Exception:
		log.warning('could not read what the results page prints')
		return None


def add_page(pages: list[PrintedPage], page: PrintedPage | None) -> None:
	if page is not None and page not in pages:
		pages.append(page)
		del pages[:-_PAGES_MAX]


def _bare(url: str) -> str:
	return url.split('#', 1)[0].rstrip('/')


def _card(url: str, base: str, pages: Iterable[PrintedPage]) -> tuple[str, str] | None:
	"""The full address and the text it stands in. An address the model was shown cut off ("https://…/abc...") is
	completed when exactly one link begins that way."""
	cut = re.sub(r'(?:\.\.\.|…)$', '', url.strip())
	want = _bare(urljoin(base, cut))
	hits: dict[str, str] = {}
	for page in reversed(list(pages)):
		if _bare(page.url) == want and cut == url.strip():
			return page.url, page.text
		for href, text, _ in page.links:
			if _bare(href) == want and cut == url.strip():
				return href, text
			if cut != url.strip() and href.startswith(want):
				hits.setdefault(_bare(href), text)
	return next(iter(hits.items())) if len(hits) == 1 else None


def keep_printed(report: CandidateReport, base: str, pages: Iterable[PrintedPage]) -> CandidateReport | None:
	"""The report with only what stands beside its link. None: no page showed that link, or not with that name."""
	found = _card(report.listing_url, base, pages)
	if found is None:
		return None
	url, raw = found
	text = f' {_norm(raw)} '
	digits = re.sub(r'\D', '', raw)
	holds = lambda value: bool(_norm(value)) and f' {_norm(value)} ' in text  # noqa: E731
	if not holds(report.name):
		return None

	def place(shown: str) -> str | None:
		if holds(shown):
			return shown
		city, _, state = (p.strip() for p in shown.rpartition(','))
		if not city or not holds(city):
			return None
		names = {state, STATE_NAMES.get(state.upper(), ''), next((c for c, n in STATE_NAMES.items() if n.lower() == state.lower()), '')}
		# A state the page does not print is the model's own idea of where that town is.
		return shown if any(n and holds(n) for n in names) else city

	return report.model_copy(update={
		'listing_url': url,
		'age': report.age if report.age is not None and holds(str(report.age)) else None,
		'locations': [p for p in map(place, report.locations) if p],
		'relatives': [r for r in report.relatives if holds(r)],
		'phones': [p for p in report.phones if len(re.sub(r'\D', '', p)) >= 7 and re.sub(r'\D', '', p)[-10:] in digits],
	})


def left_out(first: str, last: str, pages: Iterable[PrintedPage], reported: Iterable[CandidateReport]) -> list[CandidateReport]:
	"""Listings a page links to under exactly the searched name that the model did not mention. A model that overlooks one, or
	is talked out of it by the page, must not make a site look clear. Only what is beyond doubt is taken from the card; the
	listing's own page says the rest."""
	have = {_bare(c.listing_url) for c in reported}
	out: dict[str, CandidateReport] = {}
	for page in pages:
		for href, text, label in page.links:
			name = printed_name(label, first, last)
			if name and _norm(name) == _norm(label) and _bare(href) not in have and _bare(href) != _bare(page.url):
				out[_bare(href)] = card(href, text, first, last, label) or CandidateReport(listing_url=href, name=name)
	return list(out.values())


__all__ = ['PrintedPage', 'add_page', 'keep_printed', 'left_out', 'printed_page']
