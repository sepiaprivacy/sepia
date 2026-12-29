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
from .walls import SENDING_JS, sending_agrees

log = logging.getLogger('sepia.browser.prefill')

# Finds the site's own people search: a visible form with first and last name fields, or one full-name field, and
# nothing in it that a search would not ask for. A contact, newsletter, login or opt-out form has an email, a password,
# a message or an agreement to tick, and is never touched. Marks the fields; fills and submits nothing.
_FIND_JS = r"""
(() => {
  SENDING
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
  // Some searches are no <form>: a few fields and a button in a box. The box is the smallest one that has the name and a button that says "search".
  const SEARCHES = /^\W*(?:(?:people )?search(?: now| people| free)?|find(?: people| them| now)?|look ?up|go)\W*$/i;
  const saying = (b) => (b.innerText || b.value || b.getAttribute('aria-label') || '').trim();
  const partsOf = (box) => (box.tagName === 'FORM' ? [...box.elements] : [...box.querySelectorAll('input, select, textarea, button')]);
  const loose = [];
  for (const el of document.querySelectorAll('input')) {
    if (el.form || !['text', 'search', ''].includes(el.type) || !visible(el) || !['lastName', 'fullName'].includes(roleOf(describe(el)))) continue;
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < 8 && !p.querySelector('form'); p = p.parentElement, i++)
      if ([...p.querySelectorAll('button, input[type=button], input[type=submit]')].some((b) => visible(b) && SEARCHES.test(saying(b)))) { if (!loose.includes(p)) loose.push(p); break; }
  }
  let best = null;
  for (const form of [...document.querySelectorAll('form'), ...loose]) {
    const parts = partsOf(form);
    const fields = parts.filter((el) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) && el.type !== 'hidden' && visible(el));
    if (fields.some((el) => el.tagName === 'TEXTAREA' || ['password', 'file', 'email'].includes(el.type) || has(describe(el), /\b(e ?mail|password|message|comment|card)\b/))) continue;
    // Checkboxes are often tiny or drawn by CSS, so these count whether or not they look visible.
    if (parts.some((el) => el.type === 'checkbox' && (el.required || has(describe(el), /\b(agree|terms|consent|certify)\b/)))) continue;
    const roles = {};
    for (const el of fields) {
      if (el.tagName === 'INPUT' && !['text', 'search', ''].includes(el.type)) continue;
      // A list of the states is the state, whatever the field is called.
      const states = el.tagName === 'SELECT' && ['texas', 'ohio', 'maine', 'utah', 'iowa'].every((n) => [...el.options].some((o) => o.text.trim().toLowerCase() === n));
      const role = states ? 'state' : roleOf(describe(el));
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
  // The button that sends it, and what a press of it would say. And whatever stands over the form, with its own buttons.
  // One form can hold several searches, each with a button of its own: the one in the smallest box around the name is meant.
  // A plain button sends it, too, where it says "Search" and a script does the rest.
  const sends = [...best.form.querySelectorAll('button, input[type=submit], input[type=button]')].filter((b) => (b.type === 'submit' || (visible(b) && SEARCHES.test(saying(b)))) && !b.disabled);
  let button = null;
  for (let p = best.roles.lastName || best.roles.fullName; p && !button; p = p === best.form ? null : p.parentElement) button = sends.find((b) => p.contains(b) && visible(b)) || null;
  button = button || sends[0] || null;
  if (button) button.setAttribute('data-sepia-role', 'send');
  const field = best.roles.lastName || best.roles.fullName;
  field.scrollIntoView({block: 'center', behavior: 'instant'});
  return {...sending(best.form, field, button), roles: Object.keys(best.roles), action: new URL(best.form.getAttribute('action') || location.href, location.href).href};
})()
""".replace('SENDING', SENDING_JS)

# A search box with tabs ("PHONE | PEOPLE | ADDRESS") that opens on another one. Only a tab beside a field, never a link to another page.
_PEOPLE_TAB_JS = r"""
(() => {
  const SAYS = /^\W*(?:people|person|name|people search|person search|name search|(?:search )?by name)\W*$/i;
  const shown = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.visibility !== 'hidden' && c.opacity !== '0'; };
  for (const el of document.querySelectorAll('a, button, [role=tab], [role=button], label, li, span, div')) {
    const own = (el.innerText || '').trim();
    if (own.length > 30 || !SAYS.test(own) || !shown(el) || [...el.children].some((c) => SAYS.test(c.innerText || '')) || el.closest('nav, header nav, footer, aside')) continue;
    const link = el.closest('a[href]');
    if (link && /^https?:/.test(link.href) && link.href.split('#')[0] !== location.href.split('#')[0]) continue;
    // A label belongs to a field with this name; a tab stands beside another tab and over a field.
    if (el.closest('label') && el.closest('label').control && !['radio', 'checkbox'].includes(el.closest('label').control.type)) continue;
    let box = el.parentElement, near = false;
    for (let i = 0; i < 6 && box && box !== document.body && !near; i++, box = box.parentElement) near = /\b(?:phone|address|email)\b/i.test(box.innerText || '') && [...box.querySelectorAll('input:not([type=hidden])')].some(shown);
    if (!near) continue;
    el.click();
    return true;
  }
  return false;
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
  const button = at('send');
  if (button) button.click(); else form.requestSubmit();
  return done;
}
"""

# Some forms take only what is picked from the list that opens below a field. Picks the entry that says just what was typed, one field at a
# time: true when one was picked. An entry that says more ("Jane Public Jr", another state) is somebody or somewhere else and stays.
_PICK_JS = r"""
(values) => {
  const plain = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const shown = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 10 && r.height > 5 && c.visibility !== 'hidden' && c.opacity !== '0'; };
  const home = [values.state, values.stateName].filter(Boolean).map((s) => plain((values.city || '') + ' ' + s));
  const means = {fullName: [plain(values.fullName)], firstName: [plain(values.firstName)], lastName: [plain(values.lastName)], city: home, place: home, state: [plain(values.state), plain(values.stateName)]};
  for (const [role, texts] of Object.entries(means)) {
    const field = document.querySelector('input[data-sepia-role="' + role + '"]');
    if (!field || field.hasAttribute('data-sepia-picked')) continue;
    const list = document.getElementById(field.getAttribute('aria-controls') || field.getAttribute('aria-owns') || '-');
    const boxes = [list, field.parentElement, field.parentElement && field.parentElement.parentElement].filter(Boolean);
    for (const box of boxes) {
      // The box of this field alone: another field's list is not meant.
      if (box !== list && [...box.querySelectorAll('input:not([type=hidden])')].some((x) => x !== field)) continue;
      const hit = [...box.querySelectorAll('li, [role=option], button, a, div, span')].find((el) => shown(el) && !el.closest('label') && !el.querySelector('input') && texts.includes(plain(el.innerText)) && ![...el.children].some((c) => texts.includes(plain(c.innerText))));
      if (!hit) continue;
      field.setAttribute('data-sepia-picked', '');
      for (const type of ['mousedown', 'mouseup', 'click']) hit.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, view: window}));
      return true;
    }
  }
  return false;
}
"""
_PRESS_JS = "(() => { const b = document.querySelector('[data-sepia-role=send]'); if (b) b.click(); })()"

# How long the search form may take to appear, and its page to finish loading, before the form is filled. A page looked
# at once, while it is still loading, has no form yet; one submitted before its own script runs goes nowhere.
_FORM_SECONDS = 15.0
# A page that has finished loading and still shows no form after this long has none that code can use.
_NO_FORM_SECONDS = 3.0
# After submitting: how long to give the results page to replace the search page.
_SETTLE_SECONDS = 8.0
# Nothing moved for this long after the press: then a list below a field may be waiting for a pick.
_PICK_AFTER_SECONDS = 2.0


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


async def _landed(session: Any, current: str, seconds: float) -> str:
	"""The address of the page, as soon as it is another one, or after `seconds`."""
	landed = current
	for _ in range(int(seconds * 2)):
		await asyncio.sleep(0.5)
		landed = str(await session.get_current_page_url() or '')
		if landed != current:
			break
	return landed


async def _pick(session: Any, values: dict[str, str]) -> bool:
	"""Pick what was typed from the lists below the fields. True when anything was picked and the form is still there to be sent."""
	picked = False
	for _ in range(4):
		if not await evaluate(session, f'({_PICK_JS})({json.dumps(values)})'):
			break
		picked = True
		await asyncio.sleep(0.7)
	return picked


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
		if not isinstance(found, dict) and await evaluate(session, _PEOPLE_TAB_JS):
			found = await _wait_for_form(session)
		current = str(await session.get_current_page_url() or '')
		if not on_domains(current, req.domains) or forbidden_for_search(current):
			return False
		if not isinstance(found, dict):
			return False
		action = str(found.get('action') or current)
		if not on_domains(action, req.domains) or forbidden_for_search(action):
			return False
		if sending_agrees(found):
			log.info('the search form wants a legal agreement: not sent')
			return False
		values = search_values(req.inputs)
		if not all(values.get(role) for role in found['roles'] if role in ('firstName', 'lastName', 'fullName')):
			return False
		done = await evaluate(session, f'({_FILL_JS})({json.dumps(values)})')
		if not done:
			return False
		if typed is not None:
			typed.update(role for role in done if role in ('firstName', 'lastName', 'fullName'))  # sent, wherever it led
		landed = await _landed(session, current, _PICK_AFTER_SECONDS)
		if landed == current and await _pick(session, values):
			await evaluate(session, _PRESS_JS)
			landed = await _landed(session, current, _SETTLE_SECONDS)
		elif landed == current:
			landed = await _landed(session, current, _SETTLE_SECONDS - _PICK_AFTER_SECONDS)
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
