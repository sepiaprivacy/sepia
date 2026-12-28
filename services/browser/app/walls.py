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


def wall_refusal(wall: Wall) -> str:
	"""What the model is told."""
	what = 'a sign-up or login' if wall == 'account' else 'a payment'
	return (f'Refused: this is {what}. An opt-out never makes an account, never signs in and never pays. If the site has its own removal form elsewhere, '
		f'go back to it. Otherwise stop now with outcome blocked and missing {wall}.')
