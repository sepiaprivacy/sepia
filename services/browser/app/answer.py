"""What a people-search page said, read by code: no results for this name, a human check, or a refusal.

"No results" is the costliest thing to get wrong: it tells somebody who is listed that they are not. So it is only
reported when one visible sentence in the main text says exactly that and names the first and last name searched for,
on the site's own domain, on a page that has finished loading and prints that name nowhere else, except to repeat the question. The whole sentence has to
fit a known form; anything else ("no photos for ...", "no results for ... in <a place nobody searched>", a question)
proves nothing and the search stays `failed`. English only."""

from __future__ import annotations

import asyncio
import logging
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import unquote_plus, urlparse

from .domains import on_domains
from .evidence import clean
from .models import SearchRequest, Why
from .places import STATE_NAMES
from .prefill import already_searched, evaluate
from .walls import _CARD, Field as FormField, agreement

log = logging.getLogger('sepia.browser.answer')

# The visible text of the page itself, one entry per block, with whether the block is main text (true), a sidebar, menu
# or footer (false) or a button (null: it can show a person, and never says what the page found). Text nodes only: never
# a field's value or placeholder, a hidden template, a breadcrumb or the inside of a frame.
_LOOK_JS = r"""
(() => {
  const SIDE = 'nav, aside, footer, [role=navigation], [role=complementary], [role=contentinfo], ' +
    ['sidebar', 'side-bar', 'right-rail', 'left-rail', 'related', 'recent-searches', 'widget'].map((n) => `.${n}:not(html):not(body), #${n}`).join(', ');
  const SKIP = 'script, style, noscript, template, select, textarea, iframe, svg, ' +
    '[aria-label="breadcrumb" i], [aria-label="breadcrumbs" i], .breadcrumb, .breadcrumbs, #breadcrumb, #breadcrumbs';
  const seen = new Map();
  const shown = (el) => {
    if (!el || el === document.documentElement) return true;
    if (seen.has(el)) return seen.get(el);
    const c = getComputedStyle(el), r = el.getBoundingClientRect();
    const clipped = c.overflow !== 'visible' && c.display !== 'inline' && (r.width < 2 || r.height < 2);
    const ok = c.display !== 'none' && c.visibility !== 'hidden' && parseFloat(c.opacity) > 0.05 && !clipped && shown(el.parentElement);
    seen.set(el, ok);
    return ok;
  };
  const blockOf = (el) => {
    while (el !== document.body && el.parentElement && /^(inline|contents)/.test(getComputedStyle(el).display)) el = el.parentElement;
    return el;
  };
  const blocks = [];
  let last = null, size = 0;
  if (document.body) {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walk.nextNode(); n && size < 40000 && blocks.length < 3000; n = walk.nextNode()) {
      if (n.nodeType === 1) { if (n.tagName === 'BR' && last) blocks[blocks.length - 1].text += '\n'; continue; }
      const el = n.parentElement;
      if (!el || !n.data.trim()) { if (last && n.data) blocks[blocks.length - 1].text += ' '; continue; }
      if (el.closest(SKIP) || !shown(el)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.right + scrollX <= 0 || r.bottom + scrollY <= 0) continue;
      const button = el.closest('button, [role=button]:not(a)'), block = button || blockOf(el);
      if (block !== last) { blocks.push({text: '', main: button ? null : !block.closest(SIDE)}); last = block; }
      blocks[blocks.length - 1].text += n.data.replace(/\s+/g, ' ');
      size += n.data.length;
    }
  }
  const big = (el) => { const r = el.getBoundingClientRect(); return r.width >= 100 && r.height >= 50 && shown(el) && !el.closest('.grecaptcha-badge'); };
  const some = (sel, test) => [...document.querySelectorAll(sel)].some(test);
  const nav = performance.getEntriesByType('navigation')[0];
  // What the page asks of its visitor: the fields to fill in, and the buttons and boxes that may accept something, each with the words around it.
  const CHECK = '#challenge-form, .challenge-form, .cf-turnstile, .g-recaptcha, .h-captcha';
  const said = (el) => [el.innerText || '', el.type === 'submit' || el.type === 'button' ? el.value || '' : '', el.getAttribute('aria-label') || ''].join(' ').replace(/\s+/g, ' ').trim();
  const labels = (el) => [...(el.labels || [])];
  const words = (el) => ['name', 'id', 'placeholder', 'aria-label'].map((a) => el.getAttribute(a) || '').join(' ') + ' ' + labels(el).map((l) => l.innerText).join(' ').slice(0, 200);
  const inputs = [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select')].filter((el) => shown(el) && !el.closest(CHECK)).slice(0, 40);
  const wanted = inputs.map((el) => ({type: el.type || '', autocomplete: el.getAttribute('autocomplete') || '', words: words(el), main: !el.closest(SIDE)}));
  const middle = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  const over = (el) => { for (let p = el; p && p !== document.body; p = p.parentElement) if (p.matches('dialog, [role=dialog], [aria-modal=true]') || getComputedStyle(p).position === 'fixed') return !!middle && p.contains(middle); return false; };
  const names = (x) => x.type !== 'hidden' && x.type !== 'email' && /name|surname/i.test(words(x)) && !/user|company/i.test(words(x));
  // A search that is no <form>: the box around the button that has fields in it.
  const named = (el) => {
    const f = el.closest('form');
    if (f) return [...f.elements].some(names);
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < 8; p = p.parentElement, i++) { const has = [...p.querySelectorAll('input')].filter((x) => shown(x)); if (has.length) return has.some(names); }
    return false;
  };
  const accepts = [];
  const LEGAL = /agree|accept|certif|acknowledg|consent|FCRA|terms/i, SAYS = /accept|agree|consent|acknowledge|certif/i;
  const GOES = /confirm|continue|proceed|understand|search|submit|find|view|see|start|next|enter|\b(?:go|yes|ok)\b/i;
  const presses = [...document.querySelectorAll('button, [role=button], input[type=submit], input[type=button], input[type=checkbox], [role=checkbox], a')].flatMap((el) => {
    const box = el.type === 'checkbox' || el.getAttribute('role') === 'checkbox';
    // A box to tick is often drawn by its label, and hidden itself.
    if (el.closest(CHECK) || !(shown(el) || (box && labels(el).some(shown)))) return [];
    const label = (box ? [said(el), ...labels(el).map((l) => l.innerText)].join(' ').trim() || (el.parentElement.innerText || '').slice(0, 400) : said(el)).slice(0, 400);
    return SAYS.test(label) ? [{el, label, rank: 0}] : GOES.test(label) && el.tagName !== 'A' ? [{el, label, rank: 1}] : [];
  }).sort((x, y) => x.rank - y.rank);
  for (const {el, label} of presses.slice(0, 40)) {
    if (accepts.length >= 12) break;
    let around = '', near = '';
    for (let q = el; q && q !== document.documentElement && (q.innerText || '').length <= 2500; q = q.parentElement) {
      around = q.innerText || around;
      if (!near && LEGAL.test(around.replace(/\s+/g, ' ').replace(label, ''))) near = around;
    }
    if (LEGAL.test(label + around)) accepts.push({label, around, near: near || around, over: over(el), search: named(el)});
  }
  return {
    url: location.href, title: document.title || '', status: (nav && nav.responseStatus) || 0, blocks,
    loading: document.readyState !== 'complete' || some('[aria-busy=true], [role=progressbar], progress', shown),
    checkForm: some('#challenge-form, #cf-challenge-running, .challenge-form', shown),
    widget: some('iframe[src*="challenges.cloudflare.com"], iframe[src*="/recaptcha/"], iframe[src*="recaptcha.net"], ' +
      'iframe[src*="hcaptcha.com"], .cf-turnstile, .g-recaptcha, .h-captcha', big),
    fields: some('input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select',
      (el) => shown(el) && !el.closest(CHECK)),
    wanted, accepts,
  };
})()
"""

# As many blocks as _LOOK_JS brings back at most.
BLOCKS_MAX = 3000

# A human check or a refusal is a page of its own, with little else on it. An ordinary page that has these words
# somewhere (a contact form's "verify you are human", an article) is neither.
_SHORT_PAGE = 1500

_CHECK_TITLE = re.compile(r'just a moment|attention required|checking your browser|verify you are human|are you a robot|security check|one more step', re.I)
_CHECK_TEXT = re.compile(
	r"verify(?:ing)? (?:that )?you(?:'re| are) (?:a |not a )?(?:human|robot|bot)\b|performing (?:a )?security verification"
	r'|checking if (?:the|your) site connection is secure|review the security of your connection|checking your browser'
	r"|complete the (?:security check|captcha)|confirm (?:that )?you(?:'re| are) (?:a |not a )?(?:human|robot|bot)\b"
	r"|prove you(?:'re| are) (?:a |not a )?(?:human|robot|bot)\b|are you a (?:human|robot)\b|press (?:and|&) hold",
	re.I,
)
_REFUSED = re.compile(
	r'access (?:is |has been |to this (?:page|site|website) (?:is|has been) )?(?:denied|restricted|blocked)|you have been (?:temporarily )?blocked|(?:been|being|are) rate.?limited'
	r'|rate limit exceeded|too many requests|403 forbidden|unusual (?:traffic|activity)|your ip (?:address )?(?:has been|is|was) (?:blocked|banned)'
	r'|not available in your (?:country|region|location)|request (?:was |has been )?blocked',
	re.I,
)
_REFUSED_STATUS = (401, 403, 429, 451)


@dataclass(frozen=True)
class Accept:
	"""A button or a box to tick that may accept something, with the words around it."""

	label: str
	around: str
	near: str = ''
	"""The smallest of these boxes that has legal words in it."""
	over: bool = False
	"""It stands in a box over the middle of the page: nothing under it can be used."""
	search: bool = False
	"""It belongs to the form that asks for the name."""


@dataclass(frozen=True)
class PageView:
	"""One look at the page. `blocks`: the visible text of each block, and whether it is main text (None: a button)."""

	url: str = ''
	title: str = ''
	status: int = 0
	blocks: tuple[tuple[str, bool | None], ...] = ()
	loading: bool = False
	check_form: bool = False
	widget: bool = False
	fields: bool = False
	"""Something to fill in that is not part of a human check."""
	wanted: tuple[tuple[FormField, bool], ...] = ()
	"""The fields a visitor can see, and whether each is in the main part of the page."""
	accepts: tuple[Accept, ...] = ()

	@property
	def said(self) -> list[str]:
		"""Every block of text that is not a button."""
		return [text for text, main in self.blocks if main is not None]

	@property
	def short(self) -> bool:
		return sum(len(text) for text in self.said) < _SHORT_PAGE


@dataclass(frozen=True)
class Place:
	"""The place that was really searched: only what was typed, or was in the address of the results page."""

	city: str = ''
	state: str = ''

	def __str__(self) -> str:
		return ', '.join(v for v in (self.city, self.state) if v)


@dataclass(frozen=True)
class PageAnswer:
	"""What the page said and the sentence it said it in. `kind` is None when code cannot tell. `text` is only ever a
	sentence that stands on the page; when something else decided, `why` names it (`models.Why`)."""

	kind: Literal['none', 'captcha_failed', 'blocked'] | None = None
	text: str = ''
	title: str = ''
	why: Why | None = None
	status: int = field(default=0, compare=False)


# Letters that are not an accented form of another one, so NFKD leaves them as they are.
_LETTERS = str.maketrans({'ø': 'o', 'Ø': 'O', 'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ð': 'd', 'Ð': 'D', 'þ': 'th', 'Þ': 'Th', 'æ': 'ae', 'Æ': 'Ae', 'œ': 'oe', 'Œ': 'Oe', 'ß': 'ss', 'ı': 'i'})


def _norm(text: str) -> str:
	"""Lower case, no accents or punctuation, "didn't" and "can't" written out. "O'Brien" is one word, "Smith-Jones" two."""
	text = text.translate(_LETTERS)
	text = unicodedata.normalize('NFKD', text.replace('’', "'").replace('‘', "'"))
	text = ''.join(c for c in text if not unicodedata.combining(c)).casefold()
	text = re.sub(r"\bcan't\b|\bcannot\b", 'can not', text)
	text = re.sub(r"n't\b", ' not', text).replace("'", '')
	return ' '.join(re.sub(r'[^a-z0-9]+', ' ', text).split())


# Words before the dot in "Dr.", "St. Louis" or an initial do not end a sentence.
_SENTENCE_END = re.compile(r'(?<=[.!?])\s+')
_ABBREVIATED = re.compile(r'(?:^|\s)(?:[A-Za-z]|St|Ft|Mt|Jr|Sr|Mr|Mrs|Ms|Dr)\.$')


def _sentences(block: str) -> list[str]:
	"""The sentences of each line, and the whole block as one (a sentence broken over two lines)."""
	out: list[str] = []
	for line in block.split('\n'):
		start = 0
		for m in _SENTENCE_END.finditer(line):
			if not _ABBREVIATED.search(line[: m.start()]):
				out.append(line[start : m.start()])
				start = m.end()
		out.append(line[start:])
	if '\n' in block:
		out.append(block)
	return [s for s in (' '.join(x.split()) for x in out) if s]


# What a site calls the people it lists. Not "photos", "phone numbers" or "criminal records": none of those is an
# answer about the person. Nor "exact matches": then there are others.
_THING = r'(?:results?|match(?:es)?|records?|people|persons?|listings?|profiles?|one|anyone|anybody)'
_NAMED = r'(?:for|of|named|called|matching|with|under|about|on)(?: the)?(?: name)?(?: of)?'


def _asks(sentence: str) -> bool:
	return sentence.rstrip('"”\' ').endswith('?')


def _where(place: Place) -> str:
	"""The place that was searched, as a sentence may repeat it."""
	state = [x for x in (_norm(place.state), _norm(STATE_NAMES.get(place.state.upper(), ''))) if x]
	city = _norm(place.city)
	# "in Ohio" only when Ohio was searched. A site that picks a place by itself answered another question.
	places = [*state, *([city, *(f'{city} {x}' for x in state)] if city else [])]
	where = f'(?:(?: (?:in|near|from|within))? (?:{"|".join(places)}))?' if places else ''
	return f'(?: in (?:our|the|this) (?:database|records|directory|system|site))?{where}(?: in the (?:united states|us|usa))?'


def _says_none(sentence: str, first: str, last: str, place: Place) -> bool:
	"""The whole sentence says that nobody with this name was found, and nothing else."""
	f, s = _norm(first), _norm(last)
	if not f or not s:
		return False
	name = f'(?:{f} {s}|{s} {f})'
	tail = _where(place)
	was = '(?: (?:was|were|is|are|has been|have been))?'
	not_find = '(?:did not|could not|can not|do not|were not able to|are not able to|were unable to|are unable to|was unable to)'
	forms = (
		f'(?:there (?:is|are|was|were) )?(?:no|0|zero) {_THING}{was}(?: (?:found|available|returned))? {_NAMED} {name}',
		f'nothing{was} found {_NAMED} {name}',
		f'(?:we )?{not_find} (?:find|locate|have)(?: (?:any|a))?(?: {_THING})?(?: {_NAMED})? {name}',
		f'we (?:have )?(?:found|have) (?:no|0|zero) {_THING} {_NAMED} {name}',
		f'(?:your |the )?search for {name} (?:returned|produced|found|had|has) (?:no|0|zero) {_THING}',
		f'(?:your |the )?search (?:for )?{name} did not (?:return|produce|find|match|have) any {_THING}',
		f'{name} (?:was |is )?not found',
		f'{name} (?:could|can) not be found',
	)
	opening = '(?:(?:oops|unfortunately|(?:we are |were |im )?sorry)(?: but)? )*'
	return re.fullmatch(f'{opening}(?:{"|".join(forms)}){tail}', _norm(sentence)) is not None


def _repeats_the_question(sentence: str, first: str, last: str, place: Place) -> bool:
	"""The whole line only says what was searched for: "Results for ...", "You searched for ...", "Can't find ...?"."""
	name = f'(?:{_norm(first)} {_norm(last)}|{_norm(last)} {_norm(first)})'
	forms = (
		f'(?:(?:your|the|all|people|person|name|showing|viewing) )*(?:search )?results? (?:for|of|matching)(?: the name)? {name}',
		f'(?:you|we) (?:have )?(?:searched|looked)(?: for)?(?: the name)? {name}',
		f'(?:your |new |current |last )?(?:people )?search(?:ed|ing)?(?: (?:again|query|term|name))?(?: for)? {name}',
		f'(?:are you |still )?looking for {name}',
		f'home(?: (?:people|search|results?|names?|find|directory)){{0,3}} {name}',
	)
	return re.fullmatch(f'(?:{"|".join(forms)}){_where(place)}', _norm(sentence)) is not None or _says_none(sentence, first, last, place)


_PEOPLE = r'(?:results?|match(?:es)?|people|persons?|records?|listings?|profiles?)'
_NUMBER = r'(?:[1-9]\d*|one|two|three|four|five|six|seven|eight|nine|ten)'
# "Search 300 million records for free" is an advertisement, not a count.
_BETWEEN = r'(?: (?!(?:million|billion|thousand|free|of|or|and|to|in)\b)[a-z]+){0,2}'
_COUNTED = re.compile(
	r'\b(?:found|showing|displaying|viewing)(?: (?:about|over|all|at least))? [1-9]\d*\b'
	rf'|\bfound(?: (?:about|over|at least))? {_NUMBER}{_BETWEEN} {_PEOPLE}\b'
	rf'|\b{_NUMBER}{_BETWEEN} {_PEOPLE} (?:were |was )?(?:found|for|named|matching)\b'
	r'|\b[1-9]\d*(?: (?:possible|potential|likely|close|similar|other|more|total|exact)){0,2} (?:results?|match(?:es)?)\b'
	r'|\b(?:results|matches|listings|profiles) [1-9]\d*\b'
	rf'|\bfound (?:an? |some |several |multiple |many |the following )?(?:possible |potential |similar |likely |close )?{_PEOPLE}\b'
)
_LISTED = re.compile(
	r'\bage[ds]? \d{2,3}\b|\b\d{2,3} (?:years? old|yrs? old|y o)\b'
	r'|\b(?:lives|lived|resides|resided|related to|relatives|also known as|aka|current address|born in)\b'
)
_PLACE = re.compile(r"\b([A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+){0,2}),\s*(" + '|'.join([*STATE_NAMES, *STATE_NAMES.values()]) + r')\b')
_STILL_LOADING = re.compile(r'(?:(?:we are |were |still |now )*(?:loading|searching|scanning|gathering|compiling)|please wait|one moment)\b')
# How many blocks after the one with the name may still belong to the same card.
_CARD_BLOCKS = 4


# What a listing prints when it does not say "age" or "lives": a bare age, a state, a street address.
_BARE_AGE = re.compile(r'(?:1[89]|[2-9]\d|10\d)(?: (?:years?|yrs?)(?: old)?)?')
_STREET = re.compile(r'\b\d{1,6}(?: [a-z0-9]+){1,4} (?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|boulevard|blvd|way|place|pl|circle|cir|terrace|ter|highway|hwy|parkway|pkwy|trail|trl)\b')
_STATE = re.compile('|'.join([*(re.escape(code) for code in STATE_NAMES), *(f'(?i:{re.escape(name)})' for name in STATE_NAMES.values())]))
# As in packages/core/src/match.ts: words that belong to the surname after them. Sites leave them out.
_PARTICLES = frozenset('de del della la las los le van von der den di da dos du st mc mac bin al el'.split())
# A line this short beside an age or a home is the name on a card, not a sentence.
_NAME_LINE_WORDS = 6
_MIDDLE_WORDS = 3


def _fold(word: str) -> str:
	"""ö, oe and o alike: Møller, Moeller and Moller are one surname to a site."""
	return word.replace('ae', 'a').replace('oe', 'o').replace('ue', 'u')


def _surname_keys(last: str) -> set[str]:
	"""The ways a site may print this surname, each as one word: each main part of it, and all of it run together."""
	parts = _norm(last).split()
	core = [p for p in parts if p not in _PARTICLES] or parts
	return {_fold(k) for k in (*(p for p in core if len(p) > 1), ''.join(parts), ''.join(core)) if k}


def _surnames_in(words: list[str], keys: set[str]) -> list[tuple[int, int]]:
	"""Where the surname stands, also written in pieces ("O Brien", "Smith Jones", "De La Cruz")."""
	return [(i, i + n) for i in range(len(words)) for n in range(1, 5) if i + n <= len(words) and _fold(''.join(words[i : i + n])) in keys]


def _elsewhere(text: str, place: Place) -> bool:
	"""It names a city and state other than the ones searched, which are only the site repeating the question."""
	wanted = (_norm(place.state), _norm(STATE_NAMES.get(place.state.upper(), '')))
	return any(not place.city or not _norm(city).endswith(_norm(place.city)) or _norm(state) not in wanted for city, state in _PLACE.findall(text))


def _somebody_shown(texts: list[str], first: str, last: str, place: Place) -> bool:
	"""The page shows somebody, so it does not say "nobody". Meant to be too careful: a wrong yes here only means that the
	search counts as unread. Yes when the page counts results, when it prints the searched name for any reason but to
	repeat the question, or when it lists anybody with the surname, or a main part of it, in any common spelling."""
	keys, given = _surname_keys(last), _norm(first).split()
	firsts = {_fold(w) for w in (given[0], ''.join(given))}
	normal = [_norm(t) for t in texts]
	for i, text in enumerate(texts):
		if _COUNTED.search(normal[i]):
			return True
		card = [' '.join(t.split()) for t in texts[i : i + 1 + _CARD_BLOCKS]]
		near = ' '.join(normal[i : i + 1 + _CARD_BLOCKS])
		sentences = _sentences(text)
		if '\n' in text and any(_repeats_the_question(s, first, last, place) for s in sentences[:-1]):
			sentences.pop()  # the lines read as one: only for a name broken over two of them
		for sentence in sentences:
			words = _norm(sentence).split()
			at = _surnames_in(words, keys)
			if not at:
				continue
			if _repeats_the_question(sentence, first, last, place):
				if _LISTED.search(near) or _elsewhere(' \n'.join(card), place):
					return True
				continue
			if any(firsts & {_fold(w) for w in (*words[max(0, a - 1 - _MIDDLE_WORDS) : a], *words[b : b + 1])} for a, b in at):
				return True
			own = ' '.join(words)
			if _LISTED.search(own) or _STREET.search(own) or _PLACE.search(sentence) or any(_BARE_AGE.fullmatch(w) for _, b in at for w in words[b : b + 3]):
				return True
			if len(words) <= _NAME_LINE_WORDS and (_LISTED.search(near) or _PLACE.search(' \n'.join(card)) or any(_BARE_AGE.fullmatch(n) or _STREET.search(n) or _STATE.fullmatch(t) for n, t in zip(normal[i + 1 : i + 1 + _CARD_BLOCKS], card[1:]))):
				return True
	return False


def human_check(view: PageView) -> PageAnswer | None:
	"""The page is a human check, with its words when it has any. A widget embedded in an ordinary page is not one."""
	if not view.short:
		# Some sites put the check between their own menu and footer. Then the refused status and the title of the check say it together.
		return _answer(view, 'captcha_failed', why='page_title') if view.status in _REFUSED_STATUS and _CHECK_TITLE.search(view.title) and 'attention required' not in view.title.lower() and not view.fields else None
	for text in view.said:
		for sentence in _sentences(text):
			if _CHECK_TEXT.search(sentence.replace('’', "'")):
				return _answer(view, 'captcha_failed', sentence)
	# Cloudflare gives a flat refusal the same title as its check.
	if turned_away(view, words_only=True):
		return None
	if view.check_form or _CHECK_TITLE.search(view.title):
		return _answer(view, 'captcha_failed', why='check_form' if view.check_form else 'page_title')
	return None


def turned_away(view: PageView, words_only: bool = False) -> PageAnswer | None:
	"""The page refuses us (access denied, too many requests), with its words when it has any."""
	if not view.short:
		return None
	for text in view.said:
		for sentence in _sentences(text):
			if _REFUSED.search(sentence):
				return _answer(view, 'blocked', sentence)
	if _REFUSED.search(view.title):
		return _answer(view, 'blocked', why='page_title')
	return _answer(view, 'blocked', why='http_status') if view.status in _REFUSED_STATUS and not words_only else None


def _answer(view: PageView, kind: Literal['none', 'captcha_failed', 'blocked'] | None, text: str = '', why: Why | None = None) -> PageAnswer:
	return PageAnswer(kind, text, view.title, why, view.status)


def no_results(view: PageView, req: SearchRequest, place: Place) -> str | None:
	"""The sentence that says nobody with the searched name was found, or None when the page does not prove it."""
	if view.loading or not on_domains(view.url, req.domains) or view.status in _REFUSED_STATUS or view.status >= 500:
		return None
	first, last = req.inputs.names()
	if not _norm(first) or not _norm(last):
		return None
	answer: str | None = None
	others: list[str] = []
	for text, main in view.blocks:
		said = next((s for s in _sentences(text) if not _asks(s) and _says_none(s, first, last, place)), None) if main else None
		answer = answer or said
		# The rest of the block counts as evidence against, the sentence itself does not.
		lines = '\n'.join(' '.join(line.split()) for line in text.split('\n'))
		others.append((lines if said and said in lines else ' '.join(text.split())).replace(said, ' ') if said else lines)
	if answer is None or any(len(t) < 80 and _STILL_LOADING.match(_norm(t)) for t in others) or _somebody_shown(others, first, last, place):
		return None
	return answer


# Fewer characters than this beside a CAPTCHA box, and the box is what the page is about.
_BARE_PAGE = 150


def classify(view: PageView, req: SearchRequest, place: Place, sent: bool = True) -> PageAnswer:
	"""What this look at the page says. A check or a refusal comes first: such a page answers nothing. `sent`: the name
	went to the site, so this page is what came back."""
	page = human_check(view) or turned_away(view)
	if page:
		return page
	none = no_results(view, req, place)
	if none:
		return _answer(view, 'none', none)
	first = asked_first(view, sent)
	if first:
		return first
	if not view.widget:
		return _answer(view, None)
	# No answer, and a CAPTCHA box on the page. That is a human check only when there is nothing else on it and the search
	# never went out. Beside other words it may be a contact form's, and the page an answer code does not know.
	bare = not sent and sum(len(text.strip()) for text, _ in view.blocks) < _BARE_PAGE
	return _answer(view, 'captcha_failed' if bare else None, why='captcha_box')


_COOKIES = re.compile(r'\bcookies?\b', re.I)
_FOR_THE_PERSON = re.compile(r'\bFCRA\b|fair credit|permissible|\bcertify\b|own (?:purposes?|use)', re.I)
_NAME_WORDS = re.compile(r'\b(?:first|last|full|sur)[ _-]?name\b|\bsurname\b', re.I)
_EMAIL_WORDS = re.compile(r'\be-?mail\b', re.I)
_NEWSLETTER = re.compile(r'newsletter|subscribe', re.I)


def asked_first(view: PageView, sent: bool) -> PageAnswer | None:
	"""What the site wants before it shows anything: a legal agreement, a payment card, an account or an email address. None of them is given.
	Only for a page on which nobody could be read. `sent`: the name went out. Before that only what stands in front of the search counts."""
	def says(why: Why, text: str = '') -> PageAnswer:
		return _answer(view, 'blocked', text, why)

	main = [f for f, in_main in view.wanted if in_main]
	if sent and any((f.autocomplete.lower().split() or [''])[-1].startswith('cc-') or _CARD.search(f.words) for f in main):
		return says('wants_card')
	# The site's own search is still there: a field below it is no wall.
	asks = main if sent and not any(_NAME_WORDS.search(f.words) for f in main) else []
	other: Why | None = 'wants_account' if any(f.type == 'password' for f in asks) else 'wants_email' if any((f.type == 'email' or _EMAIL_WORDS.search(f.words)) and not _NEWSLETTER.search(f.words) for f in asks) else None
	for a in view.accepts:
		near = a.near or a.around
		purpose = _FOR_THE_PERSON.search(f'{a.label} {near}')
		# Once the name went out, the site's own search has nothing more to ask: what its button says is no wall before the results.
		# A cookie notice that names some terms stands in nobody's way. Terms under a field for an email address: the address is what is asked for.
		if not (sent or a.over or a.search) or (sent and a.search and not a.over) or not agreement(a.label, a.around, sends=a.search) or (not purpose and (other or _COOKIES.search(near))):
			continue
		return says('wants_agreement', next((s for s in _sentences(near) if len(s) <= 400 and s.strip() != a.label.strip() and _LEGAL.search(s)), a.label))
	return says(other) if other else None


_LEGAL = re.compile(r'\b(?:agree|accept|certify|acknowledge|consent|FCRA)\b|fair credit reporting|own (?:purposes?|use)|permissible', re.I)


def name_sent(req: SearchRequest, typed: set[str]) -> bool:
	"""The searched name was typed into the site's form, or stands in the address that was opened."""
	return bool(typed & {'firstName', 'lastName', 'fullName'}) or already_searched(req)


def searched_place(req: SearchRequest, typed: set[str]) -> Place:
	"""City and state as far as the site was really asked for them: typed into its form, or in the start address."""
	address = f' {_norm(_address_words(req.url))} '
	city, state = (req.inputs.city or '').strip(), (req.inputs.state or '').strip()
	in_address = lambda *names: any(n and f' {_norm(n)} ' in address for n in names)  # noqa: E731
	return Place(
		city=city if typed & {'city', 'place'} or in_address(city) else '',
		state=state if typed & {'state', 'place'} or in_address(state, STATE_NAMES.get(state.upper(), '')) else '',
	)


def place_answered(place: Place, view: PageView, homes: list[list[str]]) -> Place:
	"""The part of the searched place that a page listing people really answers for. Some sites take a city and list the whole country all the
	same. It counts when the page's address or title names it, or at least half of the listed people (`homes`) have lived there."""
	page = f' {_norm(_address_words(view.url))} {_norm(view.title)} '
	state = [x for x in (_norm(place.state), _norm(STATE_NAMES.get(place.state.upper(), ''))) if x]
	city = _norm(place.city)
	listed = [f' {" | ".join(_norm(h) for h in home)} ' for home in homes]
	holds = lambda words: any(f' {w} ' in page for w in words if w) or (bool(listed) and 2 * sum(any(f' {w} ' in home for w in words if w) for home in listed) >= len(listed))  # noqa: E731
	return Place(city=place.city if city and holds([city]) else '', state=place.state if state and holds(state) else '')


def _address_words(url: str) -> str:
	u = urlparse(url)
	return unquote_plus(f'{u.path}?{u.query}')


async def look(session: Any) -> PageView:
	"""One look at the current page. Touches nothing."""
	raw = await evaluate(session, _LOOK_JS)
	if not isinstance(raw, dict):
		return PageView(loading=True)
	return PageView(
		url=str(raw.get('url') or ''),
		title=str(raw.get('title') or ''),
		status=int(raw.get('status') or 0),
		blocks=tuple((str(b['text']), None if b['main'] is None else bool(b['main'])) for b in raw.get('blocks') or []),
		loading=bool(raw.get('loading')),
		check_form=bool(raw.get('checkForm')),
		widget=bool(raw.get('widget')),
		fields=bool(raw.get('fields')),
		wanted=tuple((FormField(str(f['type']), str(f['autocomplete']), str(f['words'])), bool(f['main'])) for f in raw.get('wanted') or []),
		accepts=tuple(Accept(str(a['label']), str(a['around']), str(a['near']), bool(a['over']), bool(a['search'])) for a in raw.get('accepts') or []),
	)


async def human_check_page(session: Any) -> bool:
	"""The current page is a human check, not a page of the site with a CAPTCHA widget somewhere on it."""
	return human_check(await look(session)) is not None


def in_the_way(view: PageView) -> PageAnswer | None:
	"""The page is a human check or a refusal and nothing else. A page with a form to fill in is not, also when the words
	"verify you are human" stand beside a widget in that form."""
	return None if view.fields else human_check(view) or turned_away(view)


async def check_page(session: Any) -> bool:
	"""The current page is nothing but a human check. False when it cannot be read: the caller looks again at the end."""
	try:
		now = in_the_way(await asyncio.wait_for(look(session), timeout=8))
	except Exception:
		log.warning('could not look for a human check')  # no traceback: it can carry the CDP address
		return False
	return now is not None and now.kind == 'captcha_failed'


_LOOKS = 5
_LOOK_EVERY_SECONDS = 1.5


async def read_answer(session: Any, req: SearchRequest, place: Place, sent: bool = True) -> PageAnswer:
	"""What the current page says. "No results" must stand unchanged on two looks in a row: many sites print it for a
	moment while the results are still on their way. Never raises."""
	before: PageAnswer | None = None
	try:
		for i in range(_LOOKS):
			if i:
				await asyncio.sleep(_LOOK_EVERY_SECONDS)
			view = await asyncio.wait_for(look(session), timeout=8)
			now = classify(view, req, place, sent)
			if now == before or (now.kind != 'none' and not view.loading):
				return now
			before = now if now.kind == 'none' else None
		return now if now.kind != 'none' else PageAnswer(title=now.title, status=now.status)
	except Exception:
		log.warning('could not read what the page says', exc_info=True)
		return PageAnswer()


def found_line(view: PageView, name: str) -> str:
	"""For a page that lists people: its own count ("2 results for ..."), else the line that prints this listing's name."""
	lines = [' '.join(line.split()) for text, main in view.blocks if main for line in text.split('\n')]
	wanted = _norm(name)
	return next((x for x in lines if _COUNTED.search(_norm(x))), '') or next((x for x in lines if wanted and wanted in _norm(x)), '')


def quote(text: str) -> str | None:
	"""A page's own words made safe to keep and show: at most 200 characters, no links, addresses or phone numbers."""
	text = ''.join(c for c in text if ord(c) < 0x10000 and not 0xD800 <= ord(c) <= 0xDFFF)
	return clean(text, 200) or None


__all__ = ['BLOCKS_MAX', 'PageAnswer', 'PageView', 'Place', 'check_page', 'classify', 'found_line', 'human_check', 'human_check_page', 'in_the_way', 'look', 'name_sent', 'no_results', 'place_answered', 'quote', 'read_answer', 'searched_place', 'turned_away']
