"""Read a people-search results page with plain code: every link that names the person, with the age, places and
relatives printed in the same card. Faster and far cheaper than having the model look at the page. When it finds
nothing it can be sure of, the caller lets the agent read the page as before.

A card is kept only when it prints the searched name as a person's name (in its link or heading). A relative's card
that lists the person, or an address on a street with their surname, is somebody else's record: it is dropped, never
filed under the searched name."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

from .answer import human_check_page
from .domains import on_domains
from .guard import challenge_cleared
from .models import SearchRequest
from .prefill import STATE_NAMES, evaluate
from .search import CandidateReport, clean_candidates, forbidden_for_search

log = logging.getLogger('sepia.browser.results')

# How long results may take to appear on a page that has stopped moving (progress.py waits for one that has not).
_WAIT_SECONDS = 4.0

# Links on a results page that are nobody's listing. `kin`: a person of the same name in the list of somebody's relatives, who would get that
# somebody's age and city. `ad`: an advertiser's, counted on the site's own address before it leads away. `index`: another list
# ("Ohio (1,204)", "/john-smith/oh/", an age range).
NOT_A_LISTING_JS = r"""
// The words of a box before an element, and from it on. With a space between two elements: "<h3>Jane</h3><p>Age 38</p>" is not "JaneAge 38".
const beside = (p, a) => {
  const before = [], after = [], walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) (a.contains(n) || a.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING ? after : before).push(n.data);
  return [before.join(' '), after.join(' ')];
};
const kin = (a) => {
  for (let i = 0, p = a.parentElement; i < 6 && p && p !== document.body && (p.innerText || '').length <= 1500; i++, p = p.parentElement) {
    const [before, after] = beside(p, a);
    const m = before.match(/(?:related to|relatives?|associates?|family(?: members)?)\b\W*([^]*)$/i);
    // After a card's own name come its age and home. After a relative's name they do not.
    if (!m) {
      if (/\bage[ds]?\b[\s:]*\d{2,3}\b|,\s*\d{2}\b|\b(?:lives?|lived|resid)|\b[A-Z][a-z]+,\s*[A-Z]{2}\b/i.test(after)) return false;
      continue;
    }
    return !/\d|:|\b(?:age|view|see|lives?|prior|address|phone|details?|profile|report)\b/i.test(m[1]);
  }
  return false;
};
const LABELS = new Set(('view see open show get find more full report reports details detail profile profiles record records address addresses phone phones number numbers email emails age aged born lives lived living location locations ' +
  'city state county current previous past possible relatives related associates family known also as aka name names search results result people person background check contact info information map share free your the this and for in is of at to ' +
  'net worth income score reputation education work history social media photos years year old').split(' '));
/** A line or a heading that begins with somebody's name ("Dana Reed", "Dana Reed, 71", "DANA REED Age 71"): that name, else null. */
const person = (line) => {
  const m = line.trim().match(/^(\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*){1,3})(?=$|\s*[,(|·•–—-]|\s+(?:age|aged)\b|\s+\d)/u);
  if (!m || /^[^,\n]+,\s*[A-Z]{2}\b/.test(line.trim())) return null;
  const words = m[1].toLowerCase().split(/\s+/).map((w) => w.replace(/\.$/, ''));
  const state = line.trim().match(/^[^,\n]+,\s*([A-Za-z ]+)/);
  return words.some((w) => LABELS.has(w)) || STATES.has(words.join(' ')) || (state && STATES.has(state[1].trim().toLowerCase())) ? null : m[1];
};
const ad = (a) => { const u = new URL(a.href, location.href); return /(?:^|[\/_.-])(?:add?-?click|click-?(?:out|through|track)?|sponsored|affiliates?|outbound|redirect|redir)(?:$|[\/_.-])/i.test(u.pathname); };
const STATES = new Set(STATE_LIST);
const index = (a) => {
  const u = new URL(a.href, location.href), said = (a.innerText || '').trim(), tail = decodeURIComponent(u.pathname).toLowerCase().split('/').filter(Boolean).pop() || '';
  // "Jane Doe (64)" is somebody's age, "Ohio (64)" and "Jane Doe (1,204)" are counts.
  const count = said.match(/^([^\d\n]{2,60})\(\s*([\d,]+)\s*\)$/);
  const aged = count && /^\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*){1,3}\s*$/u.test(count[1]) && !STATES.has(count[1].trim().toLowerCase()) && /^\d{2,3}$/.test(count[2]) && +count[2] >= 18 && +count[2] <= 110;
  return (count && !aged) || /^\d{1,3}\s*(?:-|–|to)\s*\d{1,3}$/.test(said) || STATES.has(tail) || STATES.has(said.toLowerCase());
};
""".replace('STATE_LIST', json.dumps(sorted({*(c.lower() for c in STATE_NAMES), *(n.lower() for n in STATE_NAMES.values()), *(n.lower().replace(' ', '-') for n in STATE_NAMES.values())})))

# For each link: the biggest box around it that is still one card, its text, and the link's own text. A box that holds
# a second listing link, a second age or a second "View details" button is two people, so growing stops before it.
_CARDS_JS = r"""
((first, last) => {
  NOT_A_LISTING
  const lastParts = last.split(/[^a-z']+/).filter(Boolean);
  const names = (s) => { const w = s.toLowerCase().split(/[^a-z']+/); return w.includes(first) && lastParts.every((p) => w.includes(p)); };
  const label = (a) => (a.innerText || a.getAttribute('aria-label') || '').trim();
  const page = location.href.split('#')[0].replace(/\/$/, '');
  const target = (a) => a.href.split('#')[0].replace(/\/$/, '');
  const VIEW = /^\s*(view|open|see|show|get)\b|\b(details?|profile|report|full record)\s*$/i;
  const AGE = /\bage[ds]?\b[\s:]*\d{2,3}\b|\b\d{2,3}\s*(?:years? old|yrs? old|y\/o)\b/gi;
  // A listing's link names the person, in its text or its address, or says it opens the details. Menus do neither.
  const opens = (a) => names(label(a)) || names(decodeURIComponent(new URL(a.href).pathname)) || VIEW.test(label(a));
  const left = {ad: 0, index: 0, kin: 0};
  const drop = (why) => { left[why]++; return false; };
  const links = [...document.querySelectorAll('a[href]')].filter((a) => /^https?:/.test(a.href) && target(a) !== page && opens(a))
    .filter((a) => (ad(a) ? drop('ad') : index(a) ? drop('index') : names(label(a)) && kin(a) ? drop('kin') : true));
  const named = (box) => new Set(links.filter((a) => box.contains(a) && names(label(a))).map(target));
  // Two buttons with the same words ("View Details", "View Details") that lead to different pages are two cards.
  const buttons = (box) => {
    const seen = new Map();
    for (const a of links) if (box.contains(a) && VIEW.test(label(a)) && !names(label(a))) seen.set(label(a).toLowerCase(), (seen.get(label(a).toLowerCase()) || new Set()).add(target(a)));
    return Math.max(0, ...[...seen.values()].map((s) => s.size));
  };
  // Somebody else's title or link in the box, or a line with their name and age: the box is more than this card. Relatives and other names of the
  // person stand in a card as well, so those do not count.
  const others = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, a[href]')].filter((el) => {
    const who = person(el.innerText || '');
    if (!who || names(who) || kin(el)) return false;
    return el.tagName !== 'A' || who.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length > 1).every((w) => decodeURIComponent(el.pathname).toLowerCase().includes(w));
  });
  const stranger = (box, a) => {
    const title = a.closest('h1, h2, h3, h4, h5, h6') || (a.querySelector('h1, h2, h3, h4, h5, h6'));
    if (others.some((el) => box.contains(el) && !a.contains(el) && !el.contains(a) && (el.tagName === 'A' || (title && el.tagName === title.tagName)))) return true;
    const own = (box.innerText || '').split(/\b(?:relatives?|related to|associates?|family|also known as|known as|aka|alias(?:es)?|other names?)\b/i)[0];
    return own.split('\n').some((l) => { const who = person(l); return who && !names(who) && /^\W*(?:(?:age|aged)\W*)?\d{2}\b/i.test(l.trim().slice(who.length)); });
  };
  const out = [], seen = new Set();
  for (const a of links) {
    if (seen.has(target(a)) || out.length >= 60) continue;
    let box = a, best = null;
    for (let i = 0; i < 8 && box && box !== document.body; i++, box = box.parentElement) {
      const text = box.innerText || '';
      // Autocomplete suggestions around a search box list names and places too: a card never holds a form field.
      if (text.length > 1500 || named(box).size > 1 || buttons(box) > 1 || (text.match(AGE) || []).length > 1 || box.querySelector('input:not([type=hidden]), select, [role=listbox], [role=option]') || stranger(box, a)) break;
      if (names(text)) best = text;
    }
    if (!best) continue;
    seen.add(target(a));
    out.push({href: a.href, text: best.slice(0, 1500), link: label(a).slice(0, 200)});
  }
  return {cards: out, left};
})
""".replace('NOT_A_LISTING', NOT_A_LISTING_JS)

# People shown without a page of their own: a name with an age, a place or relatives beside it, and at most a button that leads to a sign-up
# or a payment. No link says where such a card ends, so the box around the name stops growing at the first sign of somebody else: a box beside it
# of the same kind, or a line that begins with another name. A card that says nothing by itself then is no teaser: better none than a neighbour's age.
_TEASERS_JS = r"""
((first, last) => {
  NOT_A_LISTING
  const lastParts = last.split(/[^a-z']+/).filter(Boolean);
  const names = (s) => { const w = s.toLowerCase().split(/[^a-z']+/); return w.includes(first) && lastParts.every((p) => w.includes(p)); };
  const shown = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.visibility !== 'hidden' && c.opacity !== '0'; };
  const AGE = /\bage[ds]?\b[\s:]*\d{2,3}\b|\b\d{2,3}\s*(?:years? old|yrs? old|y\/o)\b/gi;
  const KIN_LABEL = /^\W*(?:may be |possibly )?(?:related to|relatives?|(?:possible )?associates?|family(?: members)?)\W*$/i;
  const somebodyElse = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).some((l, i, all) => {
    if (names(l) || (i && KIN_LABEL.test(all[i - 1]))) return false;
    if (person(l)) return true;
    // Whatever the capitals: a few words that are no label, and an age right behind them.
    const m = l.match(/^([\p{L}'’.-]+(?:\s+[\p{L}'’.-]+){1,3})\W+(?:age[d]?\W*)?\d{2}\b/iu);
    return !!m && !m[1].toLowerCase().split(/\s+/).some((w) => LABELS.has(w));
  });
  const oneOfMany = (box) => {
    // The cells of a row, and plain lines below each other, are one person's.
    if (box.tagName === 'TD' || (!box.className && !box.children.length)) return false;
    return !!box.parentElement && [...box.parentElement.children].some((s) => s !== box && s.tagName === box.tagName && s.className === box.className && (s.innerText || '').trim());
  };
  const heads = [...document.querySelectorAll('h1, h2, h3, h4, h5, a, strong, b, td, p, span, div')].filter((el) => {
    const own = (el.innerText || '').trim();
    return own && own.length <= 80 && names(own) && shown(el) && ![...el.children].some((c) => names(c.innerText || '')) && !el.closest('nav, footer, aside, form, [aria-label*=breadcrumb i]') && !kin(el);
  }).slice(0, 60);
  const out = [], boxes = new Set();
  for (const head of heads) {
    let box = head, best = null, at = null;
    for (let i = 0; i < 8 && box && box !== document.body; i++, box = box.parentElement) {
      const text = box.innerText || '';
      if (text.length > 1500 || heads.some((h) => h !== head && box.contains(h) && !head.contains(h)) || (text.match(AGE) || []).length > 1 || box.querySelector('input:not([type=hidden]), select') || somebodyElse(text)) break;
      best = text; at = box;
      if (oneOfMany(box)) break;
    }
    if (!best || boxes.has(at)) continue;
    boxes.add(at);
    // Another company's offer, on this site's page: it says nothing about what this site holds.
    const site = (h) => h.split('.').slice(-2).join('.');
    if ([...at.querySelectorAll('a[href]'), ...(at.closest('a[href]') ? [at.closest('a[href]')] : [])].some((a) => /^https?:/.test(a.href) && (ad(a) || site(new URL(a.href).hostname) !== site(location.hostname)))) continue;
    const here = location.href.split('#')[0].replace(/\/$/, '');
    const links = [...at.querySelectorAll('a[href]'), ...(at.closest('a[href]') ? [at.closest('a[href]')] : [])].filter((a) => /^https?:/.test(a.href) && !kin(a)).map((a) => a.href.split('#')[0].replace(/\/$/, ''));
    out.push({head: head.innerText.trim().slice(0, 200), text: best.slice(0, 1500), links: links.filter((h) => h !== here)});
  }
  return out;
})
""".replace('NOT_A_LISTING', NOT_A_LISTING_JS)

_AGE = re.compile(r'\bage[ds]?\b[\s:]*(\d{2,3})\b|\b(\d{2,3})\s*(?:years? old|yrs? old|y/o)\b', re.I)
# "Age: 70s": no age that can be compared, and still somebody's.
_DECADE = re.compile(r'\b[2-9]0s\b')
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
	if not ages:
		# "Jane Doe, 64" and "Jane Doe (64)": a number right behind the name, with nothing after it.
		after = next((m for text_ in (link, own) if (m := re.search(re.escape(shown) + r'(?:,[ \t]*(\d{2,3})|[ \t]*\((\d{2,3})\))[ \t]*(?=$|\n|[|•·,])', text_)) is not None), None)
		ages = [n for n in [int(after.group(1) or after.group(2))] if 18 <= n <= 110] if after else []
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
			page = await evaluate(session, f'({_CARDS_JS})({first!r}, {last!r})') or {}
			cards = page.get('cards') or []
			found = [c for c in (card(x['href'], x['text'], first, last, x.get('link', '')) for x in cards) if c]
			if found:
				# Counts only. When a site suddenly lists fewer people, this says whether it was us.
				log.info('listings read: %d of %d links with the name; left out: %s', len(found), len(cards), page.get('left'))
				state, city = (req.inputs.state or '').upper(), (req.inputs.city or '').lower()
				found.sort(key=lambda c: (not any(p.lower().startswith(f'{city},') for p in c.locations if city), not any(p.endswith(f', {state}') for p in c.locations if state)))
				url = str(await session.get_current_page_url() or req.url)
				return clean_candidates(found, url, req.domains, req.maxCandidates)
			await asyncio.sleep(1)
	except Exception:
		log.warning('could not read the results page in code; the agent will', exc_info=True)
	return []


async def read_teasers(session: Any, req: SearchRequest) -> list[CandidateReport]:
	"""People of the searched name whom the page shows without a page of their own that may be opened. Their `listing_url` is empty: this
	says that the site lists somebody, with these details, and not where. Never raises."""
	first, last = (n.lower() for n in req.inputs.names())
	try:
		seen: dict[tuple[Any, ...], CandidateReport] = {}
		for x in await evaluate(session, f'({_TEASERS_JS})({first!r}, {last!r})') or []:
			if any(on_domains(url, req.domains) and not forbidden_for_search(url) for url in x['links']):
				continue  # a page that may be opened: a listing, which only could not be read
			c = card('', x['text'], first, last, x['head'])
			# What the page repeats of the question ("Jane Doe in Austin, TX") is nobody: one more fact has to stand there.
			if c is not None and (c.age is not None or c.relatives or len(c.locations) > 1 or _DECADE.search(x['text'])):
				seen.setdefault((c.name.lower(), c.age, *c.locations), c)
		return list(seen.values())[: req.maxCandidates]
	except Exception:
		log.warning('could not read people without a page of their own')
		return []


__all__ = ['read_teasers', 'parse_card', 'printed_name', 'read_results']
