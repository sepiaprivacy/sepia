"""A page as a recipe compares it: the forms on it, each with its fields, its buttons and a fingerprint of its words.

Read from Browser Use's own tree of the page, which goes into frames and shadow roots and has the label a screen reader would say.
A fresh one each time: the tree the model works from can be some actions old. Nothing on the page is touched and no typed value is
read into anything that is kept."""

from __future__ import annotations

import hashlib
import logging
import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from typing import Any

from browser_use.dom.service import DomService

from .guard import _is_widget
from .recipe import CONTROLS_MAX, LABEL_MAX, TYPED, Kind, RecipeControl, about_one, choice_ok, code_name, only_asks, plain

log = logging.getLogger('sepia.browser.form_page')

_INPUTS: dict[str, Kind] = {
	'': 'text', 'text': 'text', 'search': 'text', 'email': 'email', 'tel': 'tel', 'number': 'number', 'url': 'url', 'date': 'date', 'month': 'date', 'week': 'date', 'datetime-local': 'date', 'time': 'date',
	'password': 'password', 'file': 'file', 'checkbox': 'checkbox', 'radio': 'radio', 'submit': 'button', 'button': 'button', 'image': 'button', 'reset': 'button',
}
_ROLES: dict[str, Kind] = {'checkbox': 'checkbox', 'switch': 'checkbox', 'radio': 'radio', 'button': 'button', 'link': 'link', 'combobox': 'widget', 'listbox': 'widget', 'textbox': 'widget', 'searchbox': 'widget', 'slider': 'widget', 'spinbutton': 'widget'}
_SENDS = re.compile(r'\b(?:submit|send|request|delete|remove|opt.?out|continue|next|confirm|save)\b', re.I)
_SILENT = {'script', 'style', 'noscript', 'template', 'select', 'textarea', 'svg', 'head'}
OPTIONS_MAX = 30


@dataclass
class Control:
	"""One field or button as it stands on the page now."""

	kind: Kind
	raw: str
	"""Its label as the page says it. Compared and checked, and kept only through `plain`."""
	node: Any
	click: Any
	"""What a click has to land on: the field, or its label where the field itself is drawn away."""
	name: str = ''
	required: bool = False
	on: bool = False
	options: list[str] = field(default_factory=list)
	question: str = ''
	"""What a choice answers: the legend over it, or the words before it."""
	label: Any = None
	"""The <label> of a box to tick: a click on it ticks the box."""
	stands: str | None = ''
	"""What it says without anybody touching it: the option a dropdown shows, the words of a home-made one, the value the page put into a
	field. Never what was typed. None: it could not be read."""
	unset: bool = False
	"""A dropdown at an option that sends nothing, whatever it is called."""

	@property
	def answers_nothing(self) -> bool:
		return self.stands is not None and (only_asks(self.stands) or (self.unset and not about_one(self.stands)))

	def fair(self) -> bool:
		"""May it be sent for somebody else as it stands? The page chose it, and the form says it all the same."""
		if self.kind in ('checkbox', 'radio'):
			return not self.on or choice_ok(self.raw, self.question)
		if self.stands is None:
			return False
		if self.kind == 'select':
			return self.answers_nothing or choice_ok(self.stands, self.raw)
		return self.answers_nothing or not about_one(self.stands)

	def kept(self, company: Iterable[str]) -> RecipeControl:
		listed: str | None = None
		if self.kind == 'select':
			listed = _hash('\n'.join(plain(o, company) for o in self.options)) if len(self.options) <= OPTIONS_MAX else 'many'
		return RecipeControl(kind=self.kind, label=plain(self.raw, company)[:LABEL_MAX], name=self.name, required=self.required, on=self.on, options=listed, chosen=('' if self.answers_nothing else '?' if self.stands is None else plain(self.stands, company)[:LABEL_MAX]) if self.kind == 'select' else None)  # type: ignore[arg-type]


@dataclass
class FormSeen:
	"""One form of the page, or the box that stands for one where the page has no <form>."""

	key: Any
	controls: list[Control]
	text: str
	"""Every word on it, as it stands there."""
	box: Any = None

	def kept(self, company: Iterable[str]) -> list[RecipeControl]:
		return [c.kept(company) for c in self.controls]

	def words(self, company: Iterable[str]) -> str:
		return _hash(plain(self.text, company))


@dataclass
class PageForms:
	forms: list[FormSeen]
	loose: list[Control]
	"""Buttons and links outside every form."""
	closed_frames: list[Any]
	"""Frames of another site far down the page, which are only read once they are on screen."""

	def beside(self, form: FormSeen | None, control: Control) -> list[str]:
		"""What the other buttons and links say that a person sees as one choice with this one."""
		if form is not None:
			box = {_id(n) for n in _walk(form.box)}
			return [c.raw for c in [*form.controls, *self.loose] if c is not control and c.kind in ('button', 'link') and _id(c.node) in box]
		others = {_id(c.node): c.raw for c in [*self.loose, *(c for f in self.forms for c in f.controls)] if c is not control and c.kind in ('button', 'link')}
		for box in list(_up(control.node))[1:12]:
			found = [others[_id(n)] for n in _walk(box) if _id(n) in others]
			if found:
				return found
		return []

	def at(self, node: Any) -> tuple[FormSeen | None, Control | None]:
		"""The form and the field or button an element of the page belongs to."""
		around = {_id(n) for n in _up(node)}
		# A link inside a label ("I agree to the policy") opens its page and ticks nothing.
		for c in self.loose:
			if _id(c.node) in around:
				return None, c
		for by_label in (False, True):
			for form in self.forms:
				for c in form.controls:
					if _id(c.node) in around or (by_label and c.label is not None and _id(c.label) in around):
						return form, c
		return None, None


def _hash(text: str) -> str:
	return hashlib.sha256(text.encode()).hexdigest()[:16]


def _id(node: Any) -> tuple[str, int]:
	return str(getattr(node, 'session_id', '')), int(node.backend_node_id)


def _tag(node: Any) -> str:
	return str(node.node_name or '').lower()


def _attr(node: Any, name: str) -> str:
	return str((node.attributes or {}).get(name) or '')


def _below(node: Any) -> list[Any]:
	frame = getattr(node, 'content_document', None)
	return [*(node.shadow_roots or []), *(node.children_nodes or []), *([frame] if frame is not None else [])]


def _walk(node: Any, skip_widgets: bool = True) -> Iterator[Any]:
	"""The page top to bottom, through frames and shadow roots. Human checks are left out: they are no part of a form."""
	stack = [node]
	while stack:
		n = stack.pop()
		if skip_widgets and n is not node and _is_widget(n):
			continue
		yield n
		stack.extend(reversed(_below(n)))


def _up(node: Any) -> Iterator[Any]:
	for _ in range(80):
		if node is None:
			return
		yield node
		node = node.parent_node


def _drawn(node: Any) -> bool:
	"""It takes up room on the page and can be seen."""
	seen = node.snapshot_node
	if seen is None or seen.bounds is None:
		return False
	style, box = seen.computed_styles or {}, seen.bounds
	try:
		clear = float(style.get('opacity') or 1) < 0.05
	except ValueError:
		clear = False
	return box.width > 1 and box.height > 1 and box.x + box.width > 0 and box.y + box.height > 0 and style.get('visibility') != 'hidden' and style.get('display') != 'none' and not clear


def _reachable(node: Any) -> bool:
	return node.ax_node is not None and not node.ax_node.ignored


def _prop(node: Any, name: str) -> Any:
	return next((p.value for p in (node.ax_node.properties or []) if str(getattr(p.name, 'value', p.name)) == name), None) if node.ax_node else None


def _said(node: Any, stop: set[tuple[str, int]] | None = None) -> str:
	"""The words a person can read inside an element, up to any of `stop`."""
	parts: list[str] = []

	def go(n: Any) -> bool:
		if stop and _id(n) in stop:
			return False
		if n.node_type.value == 3:
			if n.node_value.strip() and n.parent_node is not None and _drawn(n.parent_node):
				parts.append(n.node_value)
			return True
		if _tag(n) in _SILENT or _is_widget(n):
			return True
		return all(go(c) for c in _below(n))

	go(node)
	return ' '.join(' '.join(parts).split())


def _kind(node: Any) -> Kind | None:
	tag = _tag(node)
	if tag == 'input':
		kind = _attr(node, 'type').lower()
		return None if kind == 'hidden' else _INPUTS.get(kind, 'other')
	if tag in ('textarea', 'select', 'button'):
		return tag  # type: ignore[return-value]
	role = _attr(node, 'role').lower()
	if role in _ROLES:
		return _ROLES[role]
	if _attr(node, 'contenteditable') in ('true', 'plaintext-only'):
		return 'widget'
	return 'link' if tag == 'a' and _attr(node, 'href') else None


def _control(node: Any, labels: dict[tuple[str, str], Any]) -> Control | None:
	kind = _kind(node)
	if kind is None or not _reachable(node):
		return None
	click = node
	label = labels.get((str(node.session_id), _attr(node, 'id'))) or next((n for n in _up(node) if _tag(n) == 'label'), None) if kind in ('checkbox', 'radio', 'file') else None
	if not _drawn(node):
		if label is None or not _drawn(label):
			return None
		click = label
	raw = ' '.join(str(node.ax_node.name or '').split())
	if not raw and kind in ('button', 'link'):
		raw = _said(node)
	listed = [(' '.join(str(o.ax_node.name if o.ax_node and o.ax_node.name else o.get_all_children_text()).split()), o) for o in _walk(node) if _tag(o) == 'option'] if kind == 'select' else []
	options = [text for text, _ in listed]
	stands: str | None = ''
	unset = False
	if kind == 'select':
		picked = [(text, o) for text, o in listed if _prop(o, 'selected') is True]
		# Several can be selected in a list that allows it. None at all is only known there; elsewhere it could not be read.
		stands = ', '.join(text for text, _ in picked) if picked or not listed or 'multiple' in (node.attributes or {}) else None
		unset = bool(picked) and all('value' in (o.attributes or {}) and not _attr(o, 'value') for _, o in picked)
	elif kind == 'widget':
		stands = _said(node) or _attr(node, 'aria-valuetext')
	elif kind in TYPED:
		stands = _attr(node, 'value')
	return Control(
		kind=kind, raw=raw, node=node, click=click, label=label, options=options, stands=stands, unset=unset,
		name=code_name(_attr(node, 'name') or ('' if raw else _attr(node, 'id'))),
		required='required' in (node.attributes or {}) or _attr(node, 'aria-required') == 'true' or _prop(node, 'required') is True,
		on=str(_prop(node, 'checked')).lower() in ('true', 'mixed'),
	)


def _question(c: Control, group: list[Control]) -> str:
	"""The words a choice answers. For a group: the legend, or what stands before its first choice."""
	first = {_id(group[0].node), _id(group[0].click)}
	members = [_id(g.node) for g in group]
	for box in list(_up(c.node))[1:12]:
		if _tag(box) == 'label':
			continue
		legend = next((n for n in box.children_nodes or [] if _tag(n) == 'legend'), None) if _tag(box) == 'fieldset' else None
		if legend is not None:
			return _said(legend)
		name = str(box.ax_node.name or '') if box.ax_node and _attr(box, 'role') in ('radiogroup', 'group') else ''
		if name:
			return name
		inside = {_id(n) for n in _walk(box)}
		if all(m in inside for m in members):
			before = _said(box, stop=first | {_id(n) for g in group[:1] for n in _up(g.node) if _tag(n) == 'label'})
			if before:
				return before[-300:]
		if _tag(box) == 'form':
			return ''
	return ''


async def page_forms(session: Any) -> PageForms:
	"""Read the page the browser is on. Raises when it cannot be read (a page that is just being replaced)."""
	profile = session.browser_profile
	service = DomService(session, cross_origin_iframes=profile.cross_origin_iframes, max_iframes=profile.max_iframes, max_iframe_depth=profile.max_iframe_depth)
	root, _ = await service.get_dom_tree(target_id=session.agent_focus_target_id)
	nodes = list(_walk(root))
	labels = {(str(n.session_id), _attr(n, 'for')): n for n in nodes if _tag(n) == 'label' and _attr(n, 'for')}
	boxes: dict[tuple[str, int], tuple[Any, list[Control]]] = {}
	loose: list[Control] = []
	for n in nodes:
		c = _control(n, labels)
		if c is None:
			continue
		form = next((a for a in _up(n) if _tag(a) == 'form'), None)
		if form is None and c.kind not in ('button', 'link'):
			form = _box_around(n)
		if form is None:
			loose.append(c)
		else:
			boxes.setdefault(_id(form), (form, []))[1].append(c)
	# A button in the box of a page without a <form> belongs to that box.
	for key, (box, controls) in boxes.items():
		if _tag(box) != 'form':
			inside = {_id(n): i for i, n in enumerate(_walk(box))}
			mine = [c for c in loose if _id(c.node) in inside]
			loose = [c for c in loose if _id(c.node) not in inside]
			controls.extend(mine)
			controls.sort(key=lambda c: inside.get(_id(c.node), 0))
	forms = []
	for key, (box, controls) in boxes.items():
		# A link in a form ("privacy policy") is only read as words.
		loose.extend(c for c in controls if c.kind == 'link')
		controls = [c for c in controls if c.kind != 'link']
		if not controls or len(controls) > CONTROLS_MAX:
			continue
		for c in controls:
			if c.kind in ('checkbox', 'radio'):
				c.question = _question(c, [g for g in controls if g.kind == c.kind and c.name and g.name == c.name] or [c])
		forms.append(FormSeen(key=key, controls=controls, text=_said(box), box=box))
	closed = [n for n in nodes if _tag(n) == 'iframe' and n.content_document is None and _drawn(n) and n.snapshot_node.bounds.width > 100 and n.snapshot_node.bounds.height > 60]
	return PageForms(forms=forms, loose=loose, closed_frames=closed)


def _box_around(node: Any) -> Any:
	"""Where a page has no <form>: the smallest box around a field that also has a button to send it. Else the whole document."""
	last = node
	for box in _up(node):
		last = box
		if _tag(box) in ('body', 'html', '#document'):
			return box
		for n in _walk(box):
			if n is not node and _kind(n) == 'button' and _reachable(n) and _SENDS.search(str(n.ax_node.name or '')):
				return box
	return last
