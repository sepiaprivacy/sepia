"""Wait for a site that is still searching.

Many sites answer with a "Searching billions of records" screen that runs for half a minute or more, or with a few questions on the way
("Do you know their age?"). As long as such a page moves, it is waited for. The wait ends as soon as the page names people of the searched
name, says that it has nobody, turns us away, or asks for something we do not give. A question that has an "I'm not sure" gets that answer:
nothing else is pressed, nothing is typed, and no legal statement is accepted."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any
from urllib.parse import urlparse

from .answer import PageView, Place, asked_first, human_check, human_check_page, look, no_results, turned_away
from .guard import challenge_cleared
from .models import SearchRequest
from .prefill import already_searched, evaluate
from .search import forbidden_for_search
from .walls import agreement

log = logging.getLogger('sepia.browser.progress')

_LOOK_EVERY = 1.0
# A page that says it is searching may stand still this long; any other page only this long. A page that never stops changing (a row of
# reviews) and does not say that it is searching gets no more than _PLAIN_MAX.
_BUSY_QUIET, _QUIET, _PLAIN_MAX = 40.0, 5.0, 8.0
# The start page after its form was sent: the answer can take this long to replace it.
_START_QUIET = 15.0
# After the first names: the rest of the list may still be on its way.
_NAMES_QUIET = 1.0
_NAMES_MAX = 6
_SKIPS_MAX = 4
_WALL_LOOKS = 3

_BUSY = re.compile(
	r"^\W*(?:(?:we(?:'re| are)|now|still|currently|please wait|hang tight|one moment)\W+)*"
	r'(?:(?:loading|searching|scanning|gathering|compiling|building|preparing|analy[sz]ing|generating|retrieving|locating|checking|cross.?referencing|looking (?:up|for|through)|sorting|filtering|please wait|hang tight|one moment|almost (?:done|there))\b'
	r'|\d{1,2} ?%(?: (?:complete|done|loaded))?\W*$)',
	re.I,
)

# ".../2/loading/": some builders say so only in the address.
_BUSY_PATH = re.compile(r'/(?:loading|searching|processing|progress)(?:/|$)', re.I)

# How many different boxes name the person. Cheap, and only for telling when the list has stopped growing.
_NAMES_JS = r"""
((first, last) => {
  const has = (s) => { const w = s.toLowerCase().split(/[^a-z']+/); return w.includes(first) && last.split(/[^a-z']+/).filter(Boolean).every((p) => w.includes(p)); };
  const facts = /\bage[ds]?\b[\s:]*\d{2,3}\b|\b\d{2,3}\s*(?:years? old|yrs? old)\b|\b[A-Z][a-z]+,\s*[A-Z]{2}\b/;
  let n = 0;
  for (const el of document.querySelectorAll('h1, h2, h3, h4, h5, a, strong, b, td, p, span, div')) {
    const own = (el.innerText || '').trim();
    // "Searching Jane Doe in Austin, TX" names what was asked, and nobody.
    if (!own || own.length > 60 || !has(own) || /\b(?:search\w*|results?|reports?|found|for|looking|about|background|records?)\b/i.test(own) || !el.getClientRects().length || [...el.children].some((c) => has(c.innerText || ''))) continue;
    let box = el;
    for (let i = 0; i < 5 && box.parentElement && box.parentElement !== document.body && (box.parentElement.innerText || '').length < 800; i++) box = box.parentElement;
    if (facts.test(box.innerText || '')) n++;
  }
  return n;
})
"""

# "I'm not sure" below a question: the smallest element that says just that.
_SKIP_JS = r"""
(() => {
  const SAYS = /^\W*(?:i(?:['’]m| am)? not sure|not sure|i (?:do not|don['’]t) know|skip(?: (?:this|this step|this question|step|question|for now))?)\W*$/i;
  const shown = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.visibility !== 'hidden' && c.opacity !== '0' && !el.disabled; };
  for (const el of document.querySelectorAll('button, a, [role=button], label, span, p, div')) {
    const own = (el.innerText || '').trim();
    if (own.length > 40 || !SAYS.test(own) || !shown(el) || [...el.children].some((c) => SAYS.test(c.innerText || ''))) continue;
    // A link that leads somewhere is a way out, not an answer ("Skip to content").
    const link = el.closest('a[href]');
    if (link && /^https?:/.test(link.href) && link.href.split('#')[0] !== location.href.split('#')[0]) continue;
    let around = '';
    for (let p = el; p && p !== document.documentElement && (p.innerText || '').length <= 2500; p = p.parentElement) around = p.innerText || around;
    document.querySelectorAll('[data-sepia-skip]').forEach((x) => x.removeAttribute('data-sepia-skip'));
    el.setAttribute('data-sepia-skip', '');
    return {label: own, around};
  }
  return null;
})()
"""


def says_busy(view: PageView) -> bool:
	"""The page itself says that it is still searching, in a line of its own."""
	return view.loading or bool(_BUSY_PATH.search(urlparse(view.url).path)) or any(len(line) < 120 and _BUSY.match(line.strip()) for text, main in view.blocks if main is not False for line in text.split('\n'))


async def _skip(session: Any) -> bool:
	found = await evaluate(session, _SKIP_JS)
	if not isinstance(found, dict) or agreement(str(found['label']), str(found['around'])):
		return False
	await evaluate(session, "document.querySelector('[data-sepia-skip]').click()")
	return True


async def wait_for_people(session: Any, req: SearchRequest, seconds: float) -> bool:
	"""Returns when there is something to read, or nothing more to wait for. At most `seconds`: False when the site was still searching
	then. Never raises."""
	first, last = (n.lower() for n in req.inputs.names())
	started = moved = time.monotonic()
	before: Any = None
	form_sent = not already_searched(req)
	names, names_since, skips, walls, busy = 0, started, 0, 0, False
	try:
		while (now := time.monotonic()) - started < seconds:
			view = await asyncio.wait_for(look(session), timeout=8)
			if forbidden_for_search(view.url):
				return True
			shown = int(await evaluate(session, f'({_NAMES_JS})({first!r}, {last!r})') or 0)
			if shown:
				if shown != names:
					names_since = now if not names else names_since
					names, moved = shown, now
				elif now - moved >= _NAMES_QUIET:
					return True
				if now - names_since >= _NAMES_MAX:
					return True
				await asyncio.sleep(_LOOK_EVERY / 2)
				continue
			busy = says_busy(view)
			if human_check(view):
				if not await challenge_cleared(session, present=human_check_page):
					return True
				moved = time.monotonic()
				continue
			# A heading may go on saying "Searching for ..." over the form that wants something.
			walls = walls + 1 if asked_first(view, True) else 0
			if turned_away(view) or walls >= _WALL_LOOKS or (not busy and (walls or no_results(view, req, Place(req.inputs.city or '', req.inputs.state or '')))):
				return True
			print_now = (view.url, view.blocks)
			if print_now != before:
				before, moved = print_now, now
			if not view.loading and skips < _SKIPS_MAX and await _skip(session):
				skips += 1
				moved = time.monotonic()
				await asyncio.sleep(_LOOK_EVERY)
				continue
			# Still where the search was sent from: the site has not answered yet.
			waits = form_sent and view.url.split('#')[0].rstrip('/') == req.url.rstrip('/')
			most = _BUSY_QUIET if busy else _START_QUIET if waits else _QUIET
			if now - moved >= most or (not busy and not skips and now - started >= max(most, _PLAIN_MAX)):
				return not busy
			await asyncio.sleep(_LOOK_EVERY)
		return not busy
	except Exception:
		log.warning('could not follow the progress of a search')  # no traceback: it can carry the CDP address
		return True


__all__ = ['says_busy', 'wait_for_people']
