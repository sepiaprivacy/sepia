"""What an opt-out must never do, held by code: make an account, sign in, or pay. The model is told so as well (prompt.py), but a prompt
is no lock. Three things give such a step away: the address of the page, the fields of the form, and the words on its button.

Real opt-out forms ask for a name, an email address and a listing's address, and some stand on a page with a login box in its
header, or at an address that ends in /login. So a form is judged by its own fields and buttons, never by what is beside it, and the
address the operator's catalog names is where the opt-out begins, whatever it is called. People are called Pay and Cart, too: the
person's own name and the address of their listing are taken out before anything is read as a payment."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import unquote, urlparse

Wall = Literal['account', 'payment']

_EDGE = r'(?:^|[/_.\-])(?:{})(?:$|[/_.\-])'
_ACCOUNT_PATH = re.compile(_EDGE.format(r'sign-?up|sign-?in|log-?in|(?:create|new|open)-?account'), re.I)
_PAYMENT_PATH = re.compile(_EDGE.format(r'checkout|payments?|billing|purchase|(?:free-?)?trial|upgrade'), re.I)
# "pay" and "cart" are surnames as well ("/people/john-cart"), so they count only as a whole step of the address.
_PAYMENT_STEP = re.compile(r'(?:^|/)(?:pay(?:[_-]?(?:now|online|here|fee|securely))?|(?:(?:my|view|shopping|add-to)[_-]?)?cart)(?:\.\w+)?(?:$|/)', re.I)
# "Register your opt-out": these say something else on a page that is about opting out.
_ACCOUNT_PATH_SOFT = re.compile(_EDGE.format(r'register|registration'), re.I)
_PAYMENT_PATH_SOFT = re.compile(_EDGE.format(r'subscribe|subscription|pricing'), re.I)
_OPT_OUT_PATH = re.compile(r'opt-?out|remov|suppress|delet|do-?not|privacy|unsubscribe', re.I)
_ACCOUNT_HOSTS = {'login', 'signin', 'signup', 'accounts'}
_PAYMENT_HOSTS = {'checkout', 'pay', 'payments', 'billing'}

_PRICE = re.compile(r'[$€£]\s?\d|\b(?:pay|check ?out|credit card|debit card)\b', re.I)
_BUYS = re.compile(r'\b(?:buy|purchase|order now|place (?:my |your )?order|add to cart|subscribe|(?:start|begin|try)\b.{0,20}\btrial|free trial|upgrade|(?:get|unlock|view|see) (?:the |my |your )?(?:full|complete) report)\b', re.I)
_ENTERS = re.compile(r'\b(?:sign ?up|create (?:(?:an?|my|your|new|free) )*account|log ?in|sign ?in|continue with (?:google|facebook|apple|microsoft|email))\b', re.I)
_JOINS = re.compile(r'\b(?:register|join)\b', re.I)
_OPTS_OUT = re.compile(r'opt.?out|remov|delet|suppress|eras|unsubscribe|do not|request|without', re.I)

# "id card", "green card" and "business card" are no payment. A card's number, code, date or holder is.
_CARD = re.compile(r'(?<!id )(?<!id-)(?<!id_)\bcard[ _-]?(?:num|no\b|holder|cvc|cvv|code|exp|type)|(?:credit|debit|payment)[ _-]?card|name[ _-]?on[ _-]?card|\bcc[ _-]?(?:num|exp|name|csc)|\bcvv2?\b|\bcvc2?\b|\biban\b|routing[ _-]?num', re.I)


@dataclass(frozen=True)
class Field:
	"""A field of a form: its type, its autocomplete, and the words that say what it is for."""

	type: str
	autocomplete: str
	words: str


_SUFFIXES = {'jr', 'sr', 'ii', 'iii', 'iv'}
_BETWEEN = r'[\s,_+/\-]{1,3}'


def _without_names(text: str, names: Sequence[str]) -> str:
	"""The text without the full names in it, either way round and with an initial. One word of a name alone stays: "Pay now" is no name."""
	for name in names:
		words = [w for w in re.findall(r'[^\W_]+', name) if w.lower() not in _SUFFIXES]
		if len(words) < 2:
			continue
		first, *middle, last = map(re.escape, words)
		mid = f"(?:{'|'.join([*middle, r'[a-z]'])})\\.?(?![^\\W_])"
		text = re.sub(rf'(?<![^\W_])(?:{first}(?:{_BETWEEN}{mid})*{_BETWEEN}{last}|{last}{_BETWEEN}{first}(?:{_BETWEEN}{mid})*)(?![^\W_])', '~', text, flags=re.I)
	return text


def address_wall(url: str, start: str, *, names: Sequence[str] = (), listing: str = '') -> Wall | None:
	"""Is this the address of a sign-up, a login or a payment? `start`: where the opt-out begins, by the operator's catalog or the
	site's own email. That page and those below it are part of the opt-out. `names`: what the person is called. `listing`: the address of
	the listing they approved."""
	at, began = urlparse(url), urlparse(start)
	if at.scheme not in ('http', 'https'):
		return None
	home = began.path.rstrip('/')
	if at.hostname == began.hostname and (at.path.rstrip('/') == home or (home and at.path.startswith(home + '/'))) and '/' not in at.fragment:
		return None
	# "#/login" is a page of its own on many sites. What stands in the query is only passed on.
	path = at.path
	own = urlparse(listing)
	listed = own.path.rstrip('/')
	if listed and at.hostname == own.hostname and (path.rstrip('/') == listed or path.startswith(listed + '/')):
		path = path[len(listed):]
	path = _without_names(unquote(path) + (f'/{at.fragment}' if '/' in at.fragment else ''), names)
	host = (at.hostname or '').split('.')[0]
	soft = not _OPT_OUT_PATH.search(path)
	if _PAYMENT_PATH.search(path) or _PAYMENT_STEP.search(path) or (soft and _PAYMENT_PATH_SOFT.search(path)) or host in _PAYMENT_HOSTS:
		return 'payment'
	if _ACCOUNT_PATH.search(path) or (soft and _ACCOUNT_PATH_SOFT.search(path)) or (host in _ACCOUNT_HOSTS and at.hostname != began.hostname):
		return 'account'
	return None


def button_wall(label: str, *, login_is_the_way: bool = False, names: Sequence[str] = ()) -> Wall | None:
	"""Do the words on a button say that it makes an account, signs in or buys? `login_is_the_way`: the opt-out begins at a login address,
	where the site mails a link and calls that signing in. `names`: what the person is called."""
	label = _without_names(' '.join(label.split()), names)
	if not label or len(label) > 80:
		return None
	opts_out = bool(_OPTS_OUT.search(label))
	if _PRICE.search(label) or (_BUYS.search(label) and not opts_out):
		return 'payment'
	enters = _ENTERS.search(label)
	if enters and login_is_the_way and re.match(r'(?:log|sign) ?in', enters.group(0), re.I):
		enters = None
	if (enters and not re.search(r'\bwithout\b', label, re.I)) or (_JOINS.search(label) and not opts_out):
		return 'account'
	return None


def form_wall(fields: list[Field], buttons: list[str], *, login_is_the_way: bool = False, names: Sequence[str] = ()) -> Wall | None:
	"""Is this form a sign-up, a login or a payment? `fields`: those a person can see. `buttons`: the labels of those that send it."""
	if any(f.autocomplete.lower().split()[-1:] and f.autocomplete.lower().split()[-1].startswith('cc-') or _CARD.search(f.words) for f in fields):
		return 'payment'
	if any(f.type.lower() == 'password' or re.search(r'\b(?:current|new)-password\b', f.autocomplete, re.I) for f in fields):
		return 'account'
	found = [button_wall(b, login_is_the_way=login_is_the_way, names=names) for b in buttons]
	return next((w for w in found if w), None) if found and all(found) else None


# ───────────── reading a page ─────────────

# The form that has the focus, as `form_of` reads one from the tree: for a press of Enter.
FOCUSED_FORM_JS = r"""
(() => {
  let at = document.activeElement;
  while (at && at.shadowRoot && at.shadowRoot.activeElement) at = at.shadowRoot.activeElement;
  if (!at || at === document.body) return null;
  const shown = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0'; };
  const said = (el) => [el.innerText || '', el.type === 'submit' ? el.value || '' : '', el.getAttribute('aria-label') || ''].join(' ');
  const own = at.matches('button, a, input[type=submit], input[type=image], [role=button]') ? said(at) : '';
  let box = at.closest('form');
  const real = !!box;
  for (let p = at.parentElement; !box && p && p !== document.documentElement; p = p.parentElement) if (p.querySelector('input:not([type=hidden])')) box = p;
  if (!box) return { own, fields: [], buttons: [] };
  const fields = [...box.querySelectorAll('input, select, textarea')].filter((el) => el.type !== 'hidden' && shown(el)).map((el) => ({
    type: el.type || '', autocomplete: el.getAttribute('autocomplete') || '',
    words: ['name', 'id', 'placeholder', 'aria-label'].map((a) => el.getAttribute(a) || '').join(' ') + ' ' + [...(el.labels || [])].map((l) => l.innerText).join(' ').slice(0, 200) }));
  const buttons = real ? [...box.querySelectorAll('button, input[type=submit], input[type=image]')].filter((el) => (el.type === 'submit' || el.type === 'image') && shown(el)).map(said) : [];
  return { own, fields, buttons };
})()
"""

_FIELD_TAGS = {'input', 'select', 'textarea'}


def _attrs(node: Any) -> dict[str, str]:
	return {k: str(v) for k, v in (getattr(node, 'attributes', None) or {}).items()}


def _tag(node: Any) -> str:
	return str(getattr(node, 'node_name', '') or '').lower()


def _hidden(node: Any) -> bool:
	"""Hidden for certain. What cannot be told counts as shown."""
	if _attrs(node).get('type', '').lower() == 'hidden':
		return True
	seen = getattr(node, 'snapshot_node', None)
	if seen is None:
		return False
	style = getattr(seen, 'computed_styles', None) or {}
	box = getattr(seen, 'bounds', None)
	return style.get('display') == 'none' or style.get('visibility') == 'hidden' or style.get('opacity') == '0' or box is None or box.width <= 1 or box.height <= 1


def _inside(node: Any, budget: int = 3000) -> list[Any]:
	out: list[Any] = []
	stack = [node]
	while stack and len(out) < budget:
		n = stack.pop()
		out.append(n)
		stack.extend([*(getattr(n, 'children_nodes', None) or []), *(getattr(n, 'shadow_roots', None) or [])])
	return out


def _text(node: Any) -> str:
	try:
		return str(node.get_all_children_text())
	except Exception:
		return ''


def label_of(node: Any) -> str:
	"""The words of the button or link a click is on, or in."""
	at, up = node, 0
	while at is not None and up < 5:
		attrs = _attrs(at)
		if _tag(at) in ('button', 'a') or attrs.get('role') in ('button', 'link') or (_tag(at) == 'input' and attrs.get('type', '').lower() in ('submit', 'image', 'button')):
			return f'{_text(at)} {attrs.get("value", "")} {attrs.get("aria-label", "")}'
		at, up = getattr(at, 'parent_node', None), up + 1
	return _text(node)


def form_of(node: Any) -> tuple[list[Field], list[str]]:
	"""The fields and sending buttons of the form an element is in. Without a <form>: the fields of the smallest box around it that has any."""
	chain: list[Any] = []
	at = node
	while at is not None and len(chain) < 60:
		chain.append(at)
		at = getattr(at, 'parent_node', None)
	form = next((n for n in chain if _tag(n) == 'form'), None)
	parts: list[Any] = _inside(form) if form is not None else []
	if form is None:
		for box in chain[1:]:
			if _tag(box) in ('html', '#document'):
				break
			parts = _inside(box)
			if any(_tag(n) == 'input' and not _hidden(n) for n in parts):
				break
	labels = {_attrs(n).get('for', ''): _text(n) for n in parts if _tag(n) == 'label'}
	fields, buttons = [], []
	for n in parts:
		attrs, tag = _attrs(n), _tag(n)
		sends = attrs.get('type', 'submit' if tag == 'button' else '').lower() in ('submit', 'image')
		if tag in ('button', 'input') and sends:
			if form is not None and not _hidden(n):
				buttons.append(f'{_text(n)} {attrs.get("value", "")} {attrs.get("aria-label", "")}')
		elif tag in _FIELD_TAGS and not _hidden(n):
			around = getattr(n, 'parent_node', None)
			label = _text(around) if _tag(around) == 'label' else labels.get(attrs.get('id') or '-', '')
			fields.append(Field(type=attrs.get('type', ''), autocomplete=attrs.get('autocomplete', ''), words=' '.join([*(attrs.get(a, '') for a in ('name', 'id', 'placeholder', 'aria-label')), label[:200]])))
	return fields, buttons


# ───────────── agreements ─────────────

# "I agree", "Accept": the button itself says it. "Continue" says it only where the words beside it do.
_ACCEPTS = re.compile(r'\b(?:accept|agree|consent|acknowledge|certify)\b', re.I)
_GOES_ON = re.compile(r'^\W*(?:yes|ok|okay|got it|continue|proceed|confirm|i understand|understood|enter|next)\b', re.I)
_DECLINES = re.compile(r"\b(?:reject|decline|refuse|deny|disagree|not? (?:agree|accept|consent)|don['’]?t (?:agree|accept|consent))\b", re.I)
_STATEMENT = re.compile(
	r'\bFCRA\b|fair credit reporting|consumer report|permissible purpose|(?:my|your) own (?:purposes?|use)|under penalty'
	r'|\bterms (?:of (?:use|service)|and conditions|& conditions)|\buser agreement|\b(?:i|you) (?:hereby |also )?(?:certify|acknowledge)\b',
	re.I,
)
_BY_GOING_ON = re.compile(r'\bFCRA\b|fair credit reporting|permissible purpose|\b(?:i|you) (?:hereby |also |will )?(?:agree|accept|certify|acknowledge|consent)\b', re.I)
# As much text as an agreement box has around its button. More is a whole page, whose footer always names some terms.
_BOX_MAX = 2500

# "By searching, you agree to our Terms": the press is the statement, whatever the button is called. Three things in one sentence make it one:
# somebody agrees, to something legal, by an act. They come in any order.
_AGREES = re.compile(
	r"\b(?:i|you|users?|visitors?|searchers?)(?:['’]ll|['’]re|['’]m)?\b(?: [\w,'’]+){0,6}? (?:agree|accept|certify|acknowledge|consent|represent|confirm|warrant|affirm|attest|declare|swear)(?:s|ing)?\b"
	r'|\b(?:constitutes?|means|signif(?:y|ies)|indicates?|implies|is)\b(?: [\w\'’]+){0,4} (?:agreement|acceptance|consent|acknowledge?ment)\b',
	re.I,
)
_LEGAL_WORDS = re.compile(rf'{_STATEMENT.pattern}|(?<!in )\bterms\b|\bconditions\b|\bprivacy (?:policy|notice|statement)\b|\b(?:legal|user|license|licence) (?:notice|agreement|disclaimer)\b|\bdisclaimer\b', re.I)
_ONLY_COOKIES = re.compile(r'\bcookies?\b', re.I)
_BINDS = re.compile(r'\bFCRA\b|fair credit reporting|permissible purpose|\bcertify', re.I)
# What a press of a button is called, with the button it names.
_PRESSING = re.compile(r'\b(?:click|press|tapp?|hitt?|select|push|touch)(?:ing|s)?\b(?: (?:on|the))*\s*(?:["“”\'‘’]([^"“”]{1,40}?)["“”\'’]|([^,;:]{0,80}?)(?=[,;:]|\s(?:i|you|we|users?)\b|\s(?:constitutes?|means|signif|indicates?|implies|is)\b|[.!?]?\s*$))', re.I)
# Searching itself, in all its names, and going on.
_SEARCHING = re.compile(
	r'\b(?:searching|submitting|(?:performing|running|conducting|making|doing|starting|requesting|initiating|completing|sending)\b(?= (?:an?|the|this|any|your|our|my|such)?\s*(?:\w+ )?(?:search|lookup|request|query|form|inquiry))'
	r'|(?:when|if|once|before|each time|every time) (?:you|i) (?:search|submit|(?:perform|run|conduct|make|start|do) (?:an?|the|this|any|your) (?:\w+ )?(?:search|lookup|request)))\b'
	r'|\b(?:your|the|this|any|each|every) (?:people |name |records? )?(?:search|submission|request)\b(?= (?:\w+ )?(?:constitutes?|means|signif|indicates?|implies|is)\b)',
	re.I,
)
_GOING_ON = re.compile(r'\b(?:continuing|proceeding|going on|moving on|entering|viewing|accessing|(?:when|if|once) (?:you|i) (?:continue|proceed|go on|enter))\b', re.I)
_USING = re.compile(r'\b(?:using|(?:your |the |continued )*use of|(?:when|if|once) (?:you|i) use)\b', re.I)
# "By using this site": that is said of everybody who opened the page, and a press adds nothing to it. The same goes for "continuing to use".
_THE_SITE = re.compile(
	r"(?:\bcontinu\w+ (?:to |your |our |the )?)?\b(?:using|used?|visit\w*|brows\w+|access\w*|enter\w*|view\w*)\b(?: (?:the|this|our|any|of|or|and|to|using|use|visiting|browsing|browse|accessing|viewing))*"
	r"(?: [\w-]+\.(?:com|org|net|us|info)\b| (?:web ?sites?|web ?pages?|sites?|pages?)\b)",
	re.I,
)
# What somebody else's button on the page is for.
_ANOTHER = r'(?:e-?mail|newsletter|subscri\w+|sign(?:ing)?[ -]?up|account|regist\w+|comment|review|message|contact form|payment|order)\b'
_ANOTHER_ACT = re.compile(rf'\b{_ANOTHER}', re.I)
_SUBMITS_ANOTHER = re.compile(rf'\bsubmitting(?: (?:your|an?|my|this|the))? {_ANOTHER}', re.I)
_ANY_BUTTON = re.compile(r'\b(?:button|below|above|here|this|submit|search|form|continue|proceed|find|go|next|view)\b', re.I)
_SEARCH_WORDS = {'search', 'submit', 'find', 'go', 'look', 'lookup'}
_ON_WORDS = _SEARCH_WORDS | {'continue', 'next', 'view', 'start', 'proceed', 'enter'}
# A dot in "Acme.com" or before a small letter ends no sentence.
_SENTENCE = re.compile(r'(?<=[.!?])["”’)]?\s+(?=["“‘(]?[A-Z0-9])')


def _sentences(text: str) -> list[str]:
	return _SENTENCE.split(' '.join(text.split()))


def _says_the_press(sentence: str, label: str, sends: bool) -> bool:
	"""Is this button's press the act by which somebody agrees in this sentence?"""
	words = set(re.sub(r'[^a-z0-9 ]+', ' ', label.lower()).split())
	named = [a or b for a, b in _PRESSING.findall(sentence)]
	if named:
		return any(pressing_agrees(label, n, sends) for n in named)
	if _SEARCHING.search(_SUBMITS_ANOTHER.sub(' ', sentence)):
		return sends or bool(words & _SEARCH_WORDS)
	rest = sentence if _BINDS.search(sentence) else _THE_SITE.sub(' ', sentence)
	if _GOING_ON.search(rest) or _USING.search(rest):
		return sends or bool(words & _ON_WORDS)
	return False


def pressing_statement(label: str, around: str, sends: bool = False) -> str | None:
	"""The sentence by which a press of this button agrees to something legal. `sends`: it is known to send the search, whatever it is called."""
	label = ' '.join(label.split())
	if len(label) > 60 or not (label or sends):
		return None
	before = ''
	for sentence in _sentences(around):
		# Menus and headings without a full stop run into the sentence: only what is near the agreeing counts.
		for m in _AGREES.finditer(sentence):
			near = sentence[max(0, m.start() - 160) : m.end() + 300]
			if not _says_the_press(near, label, sends):
				continue
			if _ONLY_COOKIES.search(f'{before[-200:]} {near}'):
				# "By continuing you agree to our use of cookies" is a cookie notice. With terms in the same breath it is not.
				if re.search(_STATEMENT.pattern + r'|(?<!in )\bterms\b|\bconditions\b', near, re.I):
					return near
			elif _LEGAL_WORDS.search(near) or _STATEMENT.search(around):
				return near
		before = sentence
	return None


# "I agree to the Terms": bare terms count where somebody agrees to them, not wherever a footer names them.
_TO_TERMS = re.compile(r'\b(?:agree|accept|consent|acknowledge)\b[^.!?]{0,80}?(?<!in )\b(?:terms|conditions)\b', re.I)


def agreement(label: str, around: str, sends: bool = False) -> bool:
	"""Does a press of this button (or a tick in this box) accept a legal statement: terms of use, or what the records may be used for
	(FCRA)? That is for the person themselves to say. A plain cookie notice is none. `sends`: this is the button that sends the search."""
	label = ' '.join(label.split())
	if not (label or sends) or len(label) > 400 or _DECLINES.search(label):
		return False
	if _ACCEPTS.search(label):
		return bool(_STATEMENT.search(f'{label} {around}')) or any(_TO_TERMS.search(s) and not _ONLY_COOKIES.search(s) for s in (label, *_sentences(around)))
	if _GOES_ON.search(label) and _BY_GOING_ON.search(around) and _STATEMENT.search(around):
		return True
	return pressing_statement(label, around, sends) is not None


def pressing_agrees(label: str, named: str, sends: bool = False) -> bool:
	"""Is this the button that "by clicking <named> you agree" speaks of? Another button beside it is not."""
	words = re.sub(r'[^a-z0-9 ]+', ' ', label.lower()).split()
	named = re.sub(r'[^a-z0-9 ]+', ' ', named.lower())
	if words and f" {' '.join(words)} " in f" {' '.join(named.split())} ":
		return True
	return (sends or bool(set(words) & _ON_WORDS)) and (not named.strip() or (bool(_ANY_BUTTON.search(named)) and not _ANOTHER_ACT.search(named)))


# Whatever sends a search form, read on the page: the button with the words around it, what stands over the form, and the boxes in it that are
# ticked. `form` is a <form> or the box around a search that is none, `field` the one with the name.
SENDING_JS = r"""
const said = (el) => [el.innerText || '', el.type === 'submit' || el.type === 'button' ? el.value || '' : '', el.getAttribute('aria-label') || ''].join(' ').replace(/\s+/g, ' ').trim();
const wordsAround = (el) => { let around = ''; for (let p = el; p && p !== document.documentElement && (p.innerText || '').length <= 2500; p = p.parentElement) around = p.innerText || around; return around; };
const sending = (form, field, button) => {
  const seen = (el) => { for (let p = el; p && p !== document.documentElement; p = p.parentElement) { const c = getComputedStyle(p); if (c.visibility === 'hidden' || c.display === 'none' || parseFloat(c.opacity) < 0.05) return false; } return true; };
  const r = field.getBoundingClientRect();
  let over = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), box = null;
  while (over && over !== document.body && over !== document.documentElement && !over.contains(form) && !form.contains(over)) { box = over; over = over.parentElement; }
  const cover = box && !form.contains(box) && seen(box) ? {text: (box.innerText || '').slice(0, 2500), buttons: [...box.querySelectorAll('button, [role=button], a, input[type=submit], input[type=checkbox], [role=checkbox]')].slice(0, 20).map((b) => said(b) || [...(b.labels || [])].map((l) => l.innerText).join(' '))} : null;
  const ticked = [...form.querySelectorAll('input[type=checkbox]')].filter((b) => b.checked).map((b) => ([...(b.labels || [])].map((l) => l.innerText).join(' ') || (b.parentElement.innerText || '')).slice(0, 400));
  return {send: {label: button ? said(button) : '', around: wordsAround(button || form)}, cover, ticked};
};
"""


def sending_agrees(found: dict[str, Any]) -> bool:
	"""Would sending this form (`SENDING_JS`) accept a legal statement for the person: by the press itself, by a box in it that is ticked, or by
	reaching under a box that wants one first?"""
	send, cover = found.get('send') or {}, found.get('cover') or {}
	if agreement(str(send.get('label') or ''), str(send.get('around') or ''), sends=True) or any(agreement(str(t), str(t)) for t in found.get('ticked') or []):
		return True
	return any(agreement(str(b), str(cover.get('text') or '')) for b in cover.get('buttons') or [])


def _sends_form(node: Any) -> bool:
	"""The element is, or is in, a button that sends a form."""
	at, up = node, 0
	while at is not None and up < 5:
		kind = _attrs(at).get('type', 'submit' if _tag(at) == 'button' else '').lower()
		if _tag(at) in ('button', 'input') and kind in ('submit', 'image'):
			return any(_tag(n) == 'form' for n in _up(at))
		at, up = getattr(at, 'parent_node', None), up + 1
	return False


def _up(node: Any, limit: int = 60) -> list[Any]:
	out: list[Any] = []
	while node is not None and len(out) < limit:
		out.append(node)
		node = getattr(node, 'parent_node', None)
	return out


def agreement_at(node: Any) -> bool:
	"""The same, for the element a click is on."""
	label = label_of(node)
	attrs = _attrs(node)
	at, up, around = node, 0, ''
	while at is not None and up < 15:
		text = _text(at)
		if len(text) > _BOX_MAX:
			break
		around = text or around
		# A box to tick has its words beside it.
		if up <= 2 and _tag(node) == 'input' and attrs.get('type', '').lower() == 'checkbox' and not label.strip():
			label = text
		at, up = getattr(at, 'parent_node', None), up + 1
	sends = _sends_form(node)
	if sends:
		form = next(n for n in _up(node) if _tag(n) == 'form')
		# A box that came ticked says yes with the form.
		if any(agreement(words, words) for n in _inside(form) if _tag(n) == 'input' and _attrs(n).get('type', '').lower() == 'checkbox' and 'checked' in _attrs(n) for words in (_text(getattr(n, 'parent_node', None))[:400],)):
			return True
	return agreement(label, around, sends)


# The same for a press of Enter or Space: the words of what has the focus, and those around it. Enter in a field presses the button of its
# form, so then that button is what counts (`form`).
FOCUSED_BOX_JS = r"""
(() => {
  SENDING
  let at = document.activeElement;
  while (at && at.shadowRoot && at.shadowRoot.activeElement) at = at.shadowRoot.activeElement;
  if (!at || at === document.body) return null;
  const words = [at.innerText || '', at.value && ['submit', 'button', 'reset'].includes(at.type) ? at.value : '', at.getAttribute('aria-label') || '', ...[...(at.labels || [])].map((l) => l.innerText)].join(' ');
  const press = at.matches('button, a, input[type=submit], input[type=button], input[type=image], input[type=reset], [role=button]');
  const out = {label: words, around: wordsAround(at), sends: press && !!at.closest('form') && ['submit', 'image'].includes(at.type), forms: []};
  if (press && !out.sends) return out;
  const shown = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.display !== 'none' && s.visibility !== 'hidden'; };
  const BUTTONS = 'button, input[type=submit], input[type=image], input[type=button], [role=button]';
  let form = at.form || at.closest('form');
  for (let p = at.parentElement; !form && p && p !== document.documentElement; p = p.parentElement) if ([...p.querySelectorAll(BUTTONS)].some(shown)) form = p;
  if (!form) return out;
  // The browser presses the first button that sends the form. A script may press the one beside the field.
  const all = [...form.querySelectorAll(BUTTONS), ...(form.elements ? [...form.elements].filter((b) => !form.contains(b) && b.matches(BUTTONS)) : [])].filter((b) => !b.disabled);
  const sends = form.tagName === 'FORM' ? all.filter((b) => b.type === 'submit' || b.type === 'image') : all;
  let near = null;
  for (let p = at; p && !near; p = p === form ? null : p.parentElement) near = (sends.length ? sends : all).find((b) => p.contains(b) && shown(b)) || null;
  out.forms = (press ? [at] : [...new Set([sends[0] || null, near || sends[0] || null])]).map((b) => sending(form, at, b));
  return out;
})()
""".replace('SENDING', SENDING_JS)

AGREEMENT_REFUSAL = (
	'Refused: that accepts a legal statement (terms of use, or what the records may be used for). Only the person themselves may do that. '
	'If the search works without it, go on. Otherwise stop now with outcome blocked and say in notes that the site wants an agreement first.'
)


def wall_refusal(wall: Wall) -> str:
	"""What the model is told."""
	what = 'a sign-up or login' if wall == 'account' else 'a payment'
	return (f'Refused: this is {what}. An opt-out never makes an account, never signs in and never pays. If the site has its own removal form elsewhere, '
		f'go back to it. Otherwise stop now with outcome blocked and missing {wall}.')
