"""Which dropdown options the model may pick. Typing is limited to the customer's values; a dropdown is the same data
by another route, so a made-up state, birth month or title is refused here.

An option is allowed when it is one of the values (or the same value spelled the way dropdowns spell it: a state's
name for its code, a country's name for its code, a month's name for its number), or when it is about the request and
not about the person: the kind of request, who is asking, how to answer."""

from __future__ import annotations

import re

from .places import STATE_NAMES

_STATE_CODES = {name.casefold(): code for code, name in STATE_NAMES.items()}

_COUNTRIES = [
	{'us', 'usa', 'u.s.', 'u.s.a.', 'united states', 'united states of america', 'america'},
	{'uk', 'gb', 'u.k.', 'united kingdom', 'great britain', 'united kingdom of great britain and northern ireland'},
	{'ca', 'can', 'canada'},
]

_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

# Options that say what is asked, by whom and how to reply. Nothing here describes the person.
_NEUTRAL = re.compile(
	r"\b(?:delet\w*|eras\w*|remov\w*|opt(?:ing|ed)?[ -]?out|do not (?:sell|share)|don'?t (?:sell|share)|sale|sharing|"
	r'targeted advertising|privacy|personal (?:data|information)|my (?:data|information)|request|consumer|customer|'
	r'individual|myself|self|resident|authori[sz]ed agent|agent|on behalf|representative|e-?mail|yes|no|other|none|'
	r'not applicable|n/a|general)\b',
	re.I,
)
_NEUTRAL_MAX = 120


def _norm(text: str) -> str:
	return ' '.join(str(text).split()).casefold()


def allowed_choices(values: dict[str, str | list[str]]) -> set[str]:
	"""Every spelling of the supplied values a dropdown may offer, normalized."""
	out: set[str] = set()
	for key, value in values.items():
		for raw in value if isinstance(value, list) else [value]:
			v = _norm(raw)
			if not v:
				continue
			out.add(v)
			k = key.casefold()
			if 'state' in k or 'region' in k:
				if v.upper() in STATE_NAMES:
					out.add(STATE_NAMES[v.upper()].casefold())
				elif v in _STATE_CODES:
					out.add(_STATE_CODES[v].casefold())
			if 'country' in k:
				for names in _COUNTRIES:
					if v in names:
						out |= names
			if k == 'birthmonth' and v.isdigit() and 1 <= int(v) <= 12:
				name = _MONTHS[int(v) - 1]
				out |= {name, name[:3], str(int(v)), f'{int(v):02d}'}
			if k in ('birthday', 'birthyear') and v.isdigit():
				out |= {str(int(v)), f'{int(v):02d}'}
	return out


def choice_allowed(text: str, allowed: set[str]) -> bool:
	t = _norm(text)
	if not t or t in allowed:
		return True
	# "Texas resident" is about the person: a state may only be named when it is the customer's.
	if any(name.casefold() not in allowed and re.search(rf'\b{re.escape(name)}\b', t, re.I) for name in STATE_NAMES.values()):
		return False
	return len(t) <= _NEUTRAL_MAX and not any(ch.isdigit() for ch in t) and bool(_NEUTRAL.search(t))
