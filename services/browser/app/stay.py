"""Keep a search on the site it was sent to.

Some sites answer in a new tab, and some hand the search on to another company: the button opens an address there with the person's name
and city in it. Browser Use closes such a tab only after it was opened, and by then the other company has the name. So here a page of
the site itself opens in the same tab, where the search goes on reading, and a page of anybody else is stopped before its request is sent."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any
from urllib.parse import urlparse

from .domains import CAPTCHA_PATTERNS, on_domains
from .prefill import evaluate

log = logging.getLogger('sepia.browser.stay')

# Links, forms and scripts that open a new tab. The mark is a symbol, so that it is in nobody's way.
_ONE_TAB_JS = r"""
((domains, asked) => {
  const LEFT = Symbol.for('sepia.left');
  if (window[LEFT] !== undefined || window.top !== window) return;
  Object.defineProperty(window, LEFT, {value: {on: false}});
  const read = (u) => { try { return new URL(u, document.baseURI); } catch (_) { return null; } };
  const own = (at) => !/^https?:$/.test(at.protocol) || domains.some((d) => at.hostname === d || at.hostname.endsWith('.' + d));
  // An advertisement opens a tab as well. Only an address with the searched name or city in it is the search being sent on.
  const plain = (s) => { let t = s; for (let i = 0; i < 2; i++) { try { t = decodeURIComponent(t.replace(/\+/g, ' ')); } catch (_) { break; } } return ' ' + t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' '; };
  const away = (at) => { const says = plain(at.pathname + ' ' + at.search + ' ' + at.hash); if (asked.some((w) => says.includes(plain(w)))) window[LEFT].on = true; };
  const go = (u) => {
    const at = read(u);
    if (!at || at.href === 'about:blank') return;
    if (own(at)) location.assign(at.href); else away(at);
  };
  const opens = (el) => {
    const t = el.getAttribute('target') || (document.querySelector('base[target]') || {target: ''}).target || '';
    // The name of a frame on the page is no new tab: trackers post into frames of their own.
    return !!t && !['_self', '_top', '_parent'].includes(t.toLowerCase()) && ![...document.querySelectorAll('iframe[name], frame[name]')].some((f) => f.name === t);
  };
  // Some pages open an empty tab first and send it on afterwards.
  const stand_in = () => {
    const place = {assign: go, replace: go, get href() { return 'about:blank'; }, set href(u) { go(u); }};
    return {closed: false, opener: null, focus() {}, blur() {}, close() {}, document: {write() {}, open() {}, close() {}}, get location() { return place; }, set location(u) { go(String(u)); }};
  };
  window.open = (u) => { if (u) go(String(u)); return stand_in(); };
  const link = (a, e) => {
    const at = a.href && read(typeof a.href === 'string' ? a.href : a.href.baseVal);
    if (!at || !opens(a)) return true;
    if (own(at)) { a.setAttribute('target', '_self'); return true; }
    away(at);
    if (e) e.preventDefault();
    return false;
  };
  const form = (f, by) => { if (by && by.hasAttribute('formtarget')) by.setAttribute('formtarget', '_self'); if (opens(f)) f.setAttribute('target', '_self'); };
  document.addEventListener('click', (e) => { const a = e.target instanceof Element && e.target.closest('a[href], area[href]'); if (a) link(a, e); }, true);
  document.addEventListener('submit', (e) => form(e.target, e.submitter), true);
  const click = HTMLElement.prototype.click, submit = HTMLFormElement.prototype.submit;
  HTMLAnchorElement.prototype.click = function () { if (link(this, null)) click.call(this); };
  HTMLFormElement.prototype.submit = function () { form(this, null); submit.call(this); };
})
"""

_LEFT_JS = "!!(window[Symbol.for('sepia.left')] || {}).on"


class Stay:
	"""`left`: the site sent the search on to somebody else, and that page was not opened: the page itself was to go there, or a new tab with
	the searched name or city in its address. A tab without them (an advertisement) stays shut as well and says nothing about the search."""

	def __init__(self) -> None:
		self._stopped = False

	async def left(self, session: Any) -> bool:
		if self._stopped:
			return True
		try:
			return bool(await asyncio.wait_for(evaluate(session, _LEFT_JS), timeout=5))
		except Exception:
			return False


def _captcha(url: str) -> bool:
	"""A human check may move the page to its own address and back."""
	hosts = [p.removeprefix('*.') for p in CAPTCHA_PATTERNS if '/' not in p]
	return on_domains(url, hosts) or any(url.startswith(p.rstrip('*')) for p in CAPTCHA_PATTERNS if p.startswith('https://'))


async def stay_on_site(session: Any, domains: list[str], asked: list[str]) -> Stay:
	"""From now on, for this session's page. Raises when it cannot be set up: without it no name may be sent.
	`asked`: the surname and the city that are searched for."""
	stay = Stay()
	await session._cdp_add_init_script(f'{_ONE_TAB_JS.strip()}({json.dumps(domains)}, {json.dumps([w for w in asked if w.strip()])})')
	at = await session.get_or_create_cdp_session()
	cdp, sid, page = at.cdp_client, at.session_id, at.target_id
	busy: set[asyncio.Task[Any]] = set()

	async def answer(event: Any) -> None:
		url = event['request']['url']
		# Frames of others (a CAPTCHA box, an advertisement) load as before: only the page itself has to stay.
		if event.get('frameId') == page and url.startswith(('http://', 'https://')) and not on_domains(url, domains) and not _captcha(url):
			stay._stopped = True
			log.warning('a site sent a search on to %s: stopped', urlparse(url).hostname)  # not the address: it holds the name
			await cdp.send.Fetch.failRequest(params={'requestId': event['requestId'], 'errorReason': 'Aborted'}, session_id=sid)
		else:
			await cdp.send.Fetch.continueRequest(params={'requestId': event['requestId']}, session_id=sid)

	def paused(event: Any, session_id: str | None = None) -> None:
		if session_id != sid:
			return
		task = asyncio.ensure_future(answer(event))
		busy.add(task)
		task.add_done_callback(lambda t: (busy.discard(t), t.cancelled() or t.exception()))

	cdp.register.Fetch.requestPaused(paused)
	await cdp.send.Fetch.enable(params={'patterns': [{'urlPattern': '*', 'resourceType': 'Document'}]}, session_id=sid)
	return stay


__all__ = ['Stay', 'stay_on_site']
