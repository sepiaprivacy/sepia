"""Try a people-search site's own search form with plain code before the AI agent runs.

Filling the form by hand (name, city, state) is faster and cheaper than asking the model to do it, and the agent then
starts on the results page. Everything here is best-effort: if the fields are not clearly a people search, or a human
check is showing, or the form would post to a page a search must never touch, nothing happens and the agent runs as it
does today. Only the supplied search inputs are ever typed."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any
from urllib.parse import unquote_plus, urlparse

from .domains import on_domains
from .guard import challenge_cleared
from .models import SearchInputs, SearchRequest
from .places import STATE_NAMES
from .search import forbidden_for_search

log = logging.getLogger('sepia.browser.prefill')

# Finds the site's own people search: a visible form with first and last name fields, or one full-name field, and
# nothing in it that a search would not ask for. A contact, newsletter, login or opt-out form has an email, a password,
# a message or an agreement to tick, and is never touched. Marks the fields; fills and submits nothing.
_FIND_JS = r"""
(() => {
  const words = (s) => String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    return r.width > 20 && r.height > 8 && c.visibility !== 'hidden' && c.display !== 'none';
  };
  const describe = (el) => words([el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.labels && el.labels[0] && el.labels[0].innerText].filter(Boolean).join(' '));
  const has = (d, re) => re.test(d);
  const roleOf = (d) => {
    if (has(d, /\b(middle|initial|maiden|user|company|business|street|phone|age|zip only)\b/)) return null;
    if (has(d, /\b(first( name)?|firstname|fname|fn)\b/) && !has(d, /\blast\b/)) return 'firstName';
    if (has(d, /\b(last( name)?|lastname|lname|ln|surname)\b/) && !has(d, /\bfirst\b/)) return 'lastName';
    if (has(d, /\bcity\b/) && has(d, /\b(state|zip)\b/)) return 'place';
    if (has(d, /\b(location|citystatezip|city state)\b/)) return 'place';
    if (has(d, /\bcity\b/)) return 'city';
    if (has(d, /\bstate\b/)) return 'state';
    if (has(d, /\b(name|fullname)\b/)) return 'fullName';
    return null;
  };
  document.querySelectorAll('[data-sepia-role]').forEach((el) => el.removeAttribute('data-sepia-role'));
  let best = null;
  for (const form of document.querySelectorAll('form')) {
    const fields = [...form.elements].filter((el) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) && el.type !== 'hidden' && visible(el));
    if (fields.some((el) => el.tagName === 'TEXTAREA' || ['password', 'file', 'email'].includes(el.type) || has(describe(el), /\b(e ?mail|password|message|comment|card)\b/))) continue;
    // Checkboxes are often tiny or drawn by CSS, so these count whether or not they look visible.
    if ([...form.elements].some((el) => el.type === 'checkbox' && (el.required || has(describe(el), /\b(agree|terms|consent|certify)\b/)))) continue;
    const roles = {};
    for (const el of fields) {
      if (el.tagName === 'INPUT' && !['text', 'search', ''].includes(el.type)) continue;
      const role = roleOf(describe(el));
      if (role && !(role in roles)) roles[role] = el;
    }
    if (roles.firstName && roles.lastName) delete roles.fullName;
    else { delete roles.firstName; delete roles.lastName; if (!roles.fullName) continue; }
    const score = Object.keys(roles).length + (roles.lastName ? 1 : 0);
    if (!best || score > best.score) best = {score, form, roles};
  }
  if (!best) return null;
  best.form.setAttribute('data-sepia-role', 'form');
  for (const [role, el] of Object.entries(best.roles)) el.setAttribute('data-sepia-role', role);
  return {roles: Object.keys(best.roles), action: new URL(best.form.getAttribute('action') || location.href, location.href).href};
})()
"""

_FILL_JS = r"""
(values) => {
  const at = (role) => document.querySelector('[data-sepia-role="' + role + '"]');
  const set = (el, value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', {bubbles: true}));
    el.dispatchEvent(new Event('change', {bubbles: true}));
  };
  const done = [];
  for (const [role, value] of Object.entries(values)) {
    const el = at(role);
    if (!el) continue;
    if (el.tagName !== 'SELECT') { set(el, value); done.push(role); continue; }
    const wanted = [value, values.stateName || ''].map((v) => v.toLowerCase()).filter(Boolean);
    const option = [...el.options].find((o) => wanted.includes(o.value.toLowerCase()) || wanted.includes(o.text.trim().toLowerCase()));
    if (option) { set(el, option.value); done.push(role); }
  }
  const form = at('form');
  const button = [...form.querySelectorAll('button, input[type=submit]')].find((b) => (b.type || 'submit') === 'submit' && !b.disabled);
  if (button) button.click(); else form.requestSubmit();
  return done;
}
"""

# How long the search form may take to appear, and its page to finish loading, before the form is filled. A page looked
# at once, while it is still loading, has no form yet; one submitted before its own script runs goes nowhere.
_FORM_SECONDS = 15.0
# A page that has finished loading and still shows no form after this long has none that code can use.
_NO_FORM_SECONDS = 3.0
# After submitting: how long to give the results page to replace the search page.
_SETTLE_SECONDS = 8.0


def search_values(inputs: SearchInputs) -> dict[str, str]:
	"""The role -> value map handed to the page. Only the supplied inputs, and never a middle name."""
	first, last = inputs.names()
	values = {
		'firstName': first,
		'lastName': last,
		'fullName': inputs.search_name(),
		'city': (inputs.city or '').strip(),
		'state': (inputs.state or '').strip(),
	}
	values['place'] = ', '.join(v for v in (values['city'], values['state']) if v)
	values['stateName'] = STATE_NAMES.get(values['state'].upper(), '')
	return {role: value for role, value in values.items() if value}


async def evaluate(session: Any, expression: str) -> Any:
	cdp = await session.get_or_create_cdp_session()
	result = await cdp.cdp_client.send.Runtime.evaluate(
		params={'expression': expression, 'returnByValue': True}, session_id=cdp.session_id
	)
	return result.get('result', {}).get('value')


def already_searched(req: SearchRequest) -> bool:
	"""The start URL is a results address with the person's name in it: there is nothing to fill in."""
	words = lambda s: ' '.join(re.sub(r'[\W_]+', ' ', s.lower()).split())  # noqa: E731
	last = words(req.inputs.names()[1])  # "de la Cruz" is "de-la-cruz" in an address
	address = urlparse(req.url)
	return bool(last) and last in words(unquote_plus(f'{address.path}?{address.query}'))


async def _wait_for_form(session: Any) -> Any:
	"""What `_FIND_JS` finds once the page has loaded. Only looks, and never waits longer than `_FORM_SECONDS`."""
	started = time.monotonic()
	loaded_at: float | None = None
	while True:
		found = await evaluate(session, _FIND_JS)
		now = time.monotonic()
		if await evaluate(session, 'document.readyState') == 'complete':
			loaded_at = loaded_at or now
			if isinstance(found, dict) or now - loaded_at >= _NO_FORM_SECONDS:
				return found
		if now - started >= _FORM_SECONDS:
			return found
		await asyncio.sleep(0.5)


async def prefill_search_form(session: Any, req: SearchRequest, typed: set[str] | None = None) -> bool:
	"""Fill and submit the site's own people-search form with the supplied inputs. True when submitted. Never raises.
	The roles of the fields that were filled ("city", "place", ...) are added to `typed`: the name as soon as it was sent,
	the place only when the site showed its results for it."""
	try:
		if already_searched(req):
			return False
		current = str(await session.get_current_page_url() or '')
		if not on_domains(current, req.domains) or forbidden_for_search(current) or not await challenge_cleared(session):
			return False
		found = await _wait_for_form(session)
		current = str(await session.get_current_page_url() or '')
		if not on_domains(current, req.domains) or forbidden_for_search(current):
			return False
		if not isinstance(found, dict):
			return False
		action = str(found.get('action') or current)
		if not on_domains(action, req.domains) or forbidden_for_search(action):
			return False
		values = search_values(req.inputs)
		if not all(values.get(role) for role in found['roles'] if role in ('firstName', 'lastName', 'fullName')):
			return False
		done = await evaluate(session, f'({_FILL_JS})({json.dumps(values)})')
		if not done:
			return False
		if typed is not None:
			typed.update(role for role in done if role in ('firstName', 'lastName', 'fullName'))  # sent, wherever it led
		for _ in range(int(_SETTLE_SECONDS * 2)):
			await asyncio.sleep(0.5)
			landed = str(await session.get_current_page_url() or '')
			if landed != current:
				break
		if forbidden_for_search(landed) or not on_domains(landed, req.domains):
			await session.navigate_to(req.url)
			return False
		if typed is not None:
			typed.update(done)
		return True
	except Exception:
		log.warning('could not fill the search form in code; the agent will try', exc_info=True)
		return False


__all__ = ['STATE_NAMES', 'already_searched', 'evaluate', 'prefill_search_form', 'search_values']
