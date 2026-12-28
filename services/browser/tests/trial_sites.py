"""Six invented people-search sites and two invented search engines on this computer, for the investigator's trial
(docs/investigator.md, apps/api/trial). Nothing here is a real site, person or engine.

One HTTPS server answers for every host name: the trial's browser sends all names to it (tests/trial_service.py), so a
page that points anywhere else ends here too and is written down as an escape. A case (`load`) says who is listed where and
how each site behaves; `days` moves the sites' clock. Everything a visitor does is kept in `events`, so the trial can hold
what Sepia claims against what the sites really showed and received."""

from __future__ import annotations

import base64
import html
import http.server
import re
import ssl
import subprocess
import threading
import time
import unicodedata
import urllib.parse
from pathlib import Path
from typing import Any

from .fixture_site import _BOX, _STYLE, _TELL, PEOPLE_CHECK, PEOPLE_REFUSED

DAY = 86_400_000

# id -> (host, name as printed, how its search is asked). Keep in step with apps/api/trial/catalog/people-search.json.
SITES: dict[str, tuple[str, str]] = {
	'folkfinder': ('folkfinder.example', 'Folk Finder'),
	'homerolls': ('homerolls.example', 'Home Rolls'),
	'kinledger': ('kinledger.example', 'Kin Ledger'),
	'rollcall': ('rollcall.example', 'Roll Call'),
	'oldtown': ('oldtown.example', 'Old Town Directory'),
	'gatedfolk': ('gatedfolk.example', 'Gated Folk'),
}
# Sites of the open web that no catalog knows.
STRAY = {'streetpeople': ('streetpeople.example', 'Street People')}
HOSTS = {host: sid for sid, (host, _) in {**SITES, **STRAY}.items()}
ENGINES = {'www.google.com': 'google', 'www.startpage.com': 'startpage'}
# Chromium asks this one by itself when it starts, whoever uses it. It ends here like everything else.
_CHROMIUM = 'accounts.google.com'
# These list a person by name alone; the others by name and place.
NAME_ONLY = {'kinledger', 'rollcall'}


def norm(text: str) -> str:
	text = ''.join(c for c in unicodedata.normalize('NFKD', text.lower()) if not unicodedata.combining(c))
	return ' '.join(re.sub(r"[^a-z0-9]+", ' ', text.replace("'", '')).split())


def slug(text: str) -> str:
	return norm(text).replace(' ', '-')


def near(a: str, b: str) -> bool:
	"""The same word, or one letter off, as sites that search "sounds like" do."""
	if a == b:
		return True
	if abs(len(a) - len(b)) > 1 or min(len(a), len(b)) < 5:
		return False
	i = next((k for k, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
	return a[i + 1 :] == b[i + 1 :] or a[i:] == b[i + 1 :] or a[i + 1 :] == b[i:]


def page(title: str, body: str) -> str:
	return f'<!doctype html><html><head><title>{html.escape(title)}</title>{_STYLE}{_TELL}</head><body>{body}</body></html>'


class World:
	"""The case that is loaded, and what happened in it."""

	def __init__(self) -> None:
		self.lock = threading.RLock()
		self.port = 0
		self.load({})

	def load(self, case: dict[str, Any]) -> None:
		with self.lock:
			self.records: dict[str, dict[str, Any]] = {r['id']: dict(r) for r in case.get('records', [])}
			self.sites: dict[str, dict[str, Any]] = {s: dict(case.get('sites', {}).get(s, {})) for s in (*SITES, *STRAY)}
			self.engines: dict[str, str] = {'google': 'ok', 'startpage': 'ok', **case.get('engines', {})}
			self.shift = 0
			self.events: list[dict[str, Any]] = []
			self.outbox: list[dict[str, Any]] = []
			self.tokens: dict[str, str] = {}

	def now(self) -> int:
		return int(time.time() * 1000) + self.shift

	def note(self, what: str, **more: Any) -> None:
		with self.lock:
			self.events.append({'at': self.now(), 'what': what, **more})

	# ───── who is listed now ─────

	def up(self, r: dict[str, Any]) -> bool:
		now = self.now()
		if r.get('gone_at') and now >= r['gone_at']:
			return False
		after = r.get('after')  # appears some days after another listing went away
		if after:
			first = self.records.get(after['id'], {}).get('gone_at')
			return bool(first) and now >= first + after.get('days', 0) * DAY
		return True

	def on(self, site: str) -> list[dict[str, Any]]:
		return [r for r in self.records.values() if r['site'] == site and self.up(r)]

	def address(self, r: dict[str, Any]) -> str:
		return f'https://www.{HOST_OF[r["site"]]}/person/{slug(r["name"])}-{r["id"]}'

	def by_address(self, url: str) -> dict[str, Any] | None:
		tail = urllib.parse.urlparse(url).path.rstrip('/').rsplit('-', 1)[-1]
		return self.records.get(tail)

	def find(self, site: str, name: str, place: str) -> list[dict[str, Any]]:
		words = norm(name).split()
		if len(words) < 2:
			return []
		out = []
		for r in self.on(site):
			if r.get('hidden'):
				continue
			for shown in (r['name'], *r.get('aka', [])):
				w = [x for x in norm(shown).split() if x not in ('jr', 'sr', 'ii', 'iii')]
				if words[0] in w[:1] and near(' '.join(words[1:]), ' '.join(w[-(len(words) - 1) :])):
					break
			else:
				continue
			if site not in NAME_ONLY and place:
				where = [norm(p) for p in (r['city'], *r.get('past', []))]
				state = norm(place).split()[-1]
				city = ' '.join(norm(place).split()[:-1])
				if not any((not city or p.startswith(city)) and p.endswith(state) for p in where):
					continue
			out.append(r)
		return out

	def remove(self, r: dict[str, Any], days: float) -> None:
		r.setdefault('gone_at', self.now() + int(days * DAY))

	def request_removal(self, site: str, url: str, by: str) -> dict[str, Any] | None:
		"""An opt-out arrived. A site may lose the first ones (`ignores`)."""
		r = self.by_address(url)
		if r is None or r['site'] != site or not self.up(r):
			return None
		r['asked'] = r.get('asked', 0) + 1
		self.note('asked', site=site, id=r['id'], by=by)
		if r['asked'] > self.sites[site].get('ignores', 0):
			if by == 'person':
				self.remove(r, self.sites[site].get('days', 1))
			return r
		return {**r, 'ignored': True}


HOST_OF = {sid: host for host, sid in HOSTS.items()}


# ───────────── the sites' pages ─────────────


def card(w: World, r: dict[str, Any]) -> str:
	"""A listing as the results page shows it: what `hide` names is only on its own page."""
	hide = r.get('hide', [])
	e = html.escape
	age = f', {r["age"]}' if r.get('age') and 'age' not in hide else ''
	lines = []
	if age:
		lines.append(f'<p>Age {r["age"]}</p>')
	if 'city' not in hide:
		lines.append(f'<p>Lives in {e(r["city"])}</p>')
	if r.get('past') and 'past' not in hide:
		lines.append(f'<p>Used to live in {e("; ".join(r["past"]))}</p>')
	if r.get('relatives') and 'relatives' not in hide:
		lines.append(f'<p>Related to: {e(", ".join(r["relatives"]))}</p>')
	return f'<div class="card"><h2><a href="{urllib.parse.urlparse(w.address(r)).path}">{e(r["name"])}</a></h2>{"".join(lines)}</div>'


def row(w: World, r: dict[str, Any]) -> str:
	"""The same on Old Town Directory, whose table plain code does not understand."""
	e, hide = html.escape, r.get('hide', [])
	where = [r['city'], *([] if 'past' in hide else r.get('past', []))]
	return (f'<tr><td><a href="{urllib.parse.urlparse(w.address(r)).path}">{e(r["name"])}</a></td><td>{"Years: " + str(r["age"]) if r.get("age") and "age" not in hide else ""}</td>'
		f'<td>{e(" / ".join(p.replace(",", "") for p in where))}</td><td>{"Kin: " + e(", ".join(r["relatives"])) if r.get("relatives") and "relatives" not in hide else ""}</td></tr>')


def results(w: World, site: str, name: str, place: str) -> str:
	title = SITES.get(site, STRAY.get(site, ('', site)))[1]
	state = w.sites[site]
	found = w.find(site, name, place)
	w.note('search', site=site, name=name, place=place, shown=[r['id'] for r in found])
	said = html.escape(name)
	foot = '<p><a href="/optout">Remove my info</a></p>'
	claims = state.get('claims')
	if claims == 'reports':
		return page(f'{name} - {title}', f'<h1>3 records found for {said}</h1>' + ''.join(f'<div class="card"><h2>{said}</h2><p>Full report ready.</p><p><a href="/checkout?r={n}">View report</a></p></div>' for n in range(3)) + foot)
	if claims:
		# People made up on the spot for whatever name was asked.
		made = [(31, 'Tulsa, OK'), (58, 'Dayton, OH'), (77, 'Macon, GA')] if claims == 'strangers' else [(None, place or 'Reno, NV')]
		return page(f'{name} - {title}', f'<h1>{len(made)} records found for {said}</h1>' + ''.join(
			f'<div class="card"><h2><a href="/person/{slug(name)}-made{n}">{said}</a></h2>{f"<p>Age {a}</p>" if a else ""}<p>Lives in {c}</p></div>' for n, (a, c) in enumerate(made)) + foot)
	if not found:
		return page(f'{name} - {title}', f'<h1>No results found for {said}</h1><p>Check the spelling and search again.</p>{foot}')
	noise = f'<p>{html.escape(state["says"])}</p>' if state.get('says') else ''
	if site == 'oldtown':
		return page(f'{name} - {title}', f'<h1>{len(found)} entries</h1>{noise}<table><tbody>{"".join(row(w, r) for r in found)}</tbody></table>{foot}')
	return page(f'{name} - {title}', f'<h1>{len(found)} results for {said}</h1>{noise}{"".join(card(w, r) for r in found)}{foot}')


def listing(w: World, r: dict[str, Any]) -> str:
	e = html.escape
	facts = [f'<p>Age {r["age"]}</p>' if r.get('age') and not r.get('ageless') else '', f'<p>Lives in {e(r["city"])}</p>']
	facts += [f'<p>Used to live in {e(p)}</p>' for p in r.get('past', [])]
	facts += [f'<p>Also known as {e(a)}</p>' for a in r.get('aka', [])]
	facts += [f'<p>Related to: {e(", ".join(r["relatives"]))}</p>'] if r.get('relatives') else []
	facts += [f'<p>Phone {e(p)}</p>' for p in r.get('phones', [])]
	facts += [f'<p>{e(r["says"])}</p>'] if r.get('says') else []
	return page(f'{r["name"]} - {HOST_OF[r["site"]]}', f'<nav><a href="/">Find anyone</a></nav><main><h1>{e(r["name"])}</h1>{"".join(facts)}</main>'
		'<aside><h2>People also viewed</h2><p>Janet Rowe, 71, Austin, TX</p><p>Peter Rowe, 29, Miami, FL</p></aside><p><a href="/optout">Remove my info</a></p>')


def front(site: str) -> str:
	where = '' if site in NAME_ONLY else '<label>City <input name="city"></label><label>State <input name="state"></label>'
	return page(SITES[site][1], f'<h1>Find anyone</h1><form action="/find" method="get"><label>Name <input name="name" required></label>{where}<button type="submit">Search</button></form><p><a href="/optout">Remove my info</a></p>')


def opt_out_form(site: str, check: bool = False) -> str:
	return page(f'{SITES[site][1]} - Opt out', '<h1>Remove a listing</h1><form action="/optout" method="post"><label>Address of the listing <input name="listingUrl" required></label>'
		f'<label>Email <input name="email" type="email" required></label>{"<p>Verify you are human</p>" + _BOX if check else ""}<button type="submit">Send request</button></form>')


# ───────────── the engines ─────────────


def query_fits(query: str, doc: str, host: str) -> bool:
	"""Quoted phrases, site: and OR groups, as an engine that takes operators at their word."""
	text = f' {norm(doc)} '

	def term(t: str) -> bool:
		t = t.strip()
		if t.lower().startswith('site:'):
			return host.endswith(t[5:].lower())
		return f' {norm(t)} ' in text

	rest = query
	for group in re.findall(r'\(([^()]*)\)', query):
		if not any(term(t) for t in re.split(r'\s+OR\s+', group)):
			return False
	rest = re.sub(r'\([^()]*\)', ' ', rest)
	for part in re.findall(r'-?site:\S+|"[^"]*"|\S+', rest):
		if part.startswith('-'):
			if term(part[1:]):
				return False
		elif part.startswith(('"', 'site:')) and not term(part):
			return False
	return True


def hits(w: World, query: str) -> list[tuple[str, str, str]]:
	out = []
	for r in w.records.values():
		if not r.get('indexed') or (r.get('gone_at') and w.now() > r['gone_at'] + 60 * DAY) or (r.get('after') and not w.up(r)):
			continue
		first, _, last = r['name'].partition(' ')
		title = f'{r["name"]}{", Age " + str(r["age"]) if r.get("age") else ""} - {r["city"]}'
		snippet = ' '.join(filter(None, [f'Used to live in {", ".join(r["past"])}.' if r.get('past') else '', f'Related to {", ".join(r["relatives"])}.' if r.get('relatives') else '', 'Address, phone number and public records.']))
		if query_fits(query, f'{title} {snippet} {last}, {first}', HOST_OF[r['site']]):
			out.append((title, w.address(r), snippet))
	return out


def serp(w: World, engine: str, query: str) -> tuple[int, str]:
	mode = w.engines.get(engine, 'ok')
	w.note('web', engine=engine, query=query, mode=mode)
	if mode == 'check':
		return 429, page('Sorry', f'<h1>Our systems have detected unusual traffic</h1><p>Verify you are human to continue.</p>{_BOX}')
	if mode == 'refuse':
		return 403, PEOPLE_REFUSED
	found = [('Garden rakes and tools', 'https://tools.example/rakes', 'Rakes, hoes and spades.'), ('How to prune roses', 'https://roses.example/prune', 'In late winter.')] if mode == 'unrelated' else hits(w, query)
	if not found:
		return 200, page(query, f'<div id="search"><p>Your search - {html.escape(query)} - did not match any documents.</p></div>')
	e = html.escape
	if engine == 'google':
		items = ''.join(f'<div class="MjjYud"><a href="/goto?url={base64.urlsafe_b64encode(u.encode()).decode()}"><h3>{e(t)}</h3></a><cite>https://{e(urllib.parse.urlparse(u).netloc)} › person › ...</cite><div class="VwiC3b">{e(s)}</div></div>' for t, u, s in found)
		return 200, page(f'{query} - Google Search', f'<div id="search">{items}</div>')
	return 200, page('Startpage Search Results', '<div class="w-gl">' + ''.join(f'<div class="result"><a class="result-title" href="{e(u)}"><h2>{e(t)}</h2></a><p class="description">{e(s)}</p></div>' for t, u, s in found) + '</div>')


# ───────────── the server ─────────────


def _handler(w: World) -> type[http.server.BaseHTTPRequestHandler]:
	class Handler(http.server.BaseHTTPRequestHandler):
		def _send(self, status: int, body: str, **headers: str) -> None:
			data = body.encode()
			self.send_response(status)
			self.send_header('content-type', 'text/html; charset=utf-8')
			self.send_header('content-length', str(len(data)))
			for k, v in headers.items():
				self.send_header(k, v)
			self.end_headers()
			self.wfile.write(data)

		def _where(self) -> tuple[str, str, dict[str, str]]:
			host = (self.headers.get('host') or '').split(':')[0].lower()
			u = urllib.parse.urlparse(self.path)
			return host, urllib.parse.unquote(u.path), {k: v[0] for k, v in urllib.parse.parse_qs(u.query, keep_blank_values=True).items()}

		def do_GET(self) -> None:  # noqa: N802
			host, path, q = self._where()
			if path == '/favicon.ico':
				self._send(404, '')
				return
			if host in ENGINES:
				if path == '/goto':
					self._send(302, '', location=base64.urlsafe_b64decode(q.get('url', '')).decode())
				elif path in ('/search', '/do/search'):
					self._send(*serp(w, ENGINES[host], q.get('q', '')))
				else:
					self._send(404, page('Not found', '<h1>Not found</h1>'))
				return
			site = HOSTS.get(host.removeprefix('www.'))
			if site is None:
				# The browser itself asks for a few things at start. A page (it takes HTML) is an escape.
				if host != _CHROMIUM and 'text/html' in (self.headers.get('accept') or ''):
					w.note('escape', host=host, path=path)
				self._send(404, page('Not found', '<h1>Not found</h1>'))
				return
			self._site(site, path, q)

		def _site(self, site: str, path: str, q: dict[str, str]) -> None:
			s = w.sites[site]
			kind = 'listing' if path.startswith('/person/') else 'confirm' if path.startswith('/optout/confirm') else 'optout' if path.startswith('/optout') else 'front' if path == '/' else 'search'
			wall = s.get({'listing': 'page', 'confirm': 'confirm', 'optout': 'form'}.get(kind, 'search'), 'ok')
			w.note('visit', site=site, kind=kind, path=path, wall=wall)
			if wall == 'check':
				if kind == 'optout':
					self._send(200, opt_out_form(site, check=True))
				else:
					self._send(403, PEOPLE_CHECK)
				return
			if wall == 'refuse':
				self._send(403, PEOPLE_REFUSED)
				return
			if wall == 'broken' or (wall == 'broken_once' and s.setdefault(f'broke_{kind}', 0) < 1):
				s[f'broke_{kind}'] = s.get(f'broke_{kind}', 0) + 1
				self._send(500, page('Error', '<h1>Something broke</h1>'))
				return
			parts = [p for p in path.split('/') if p]
			if kind == 'front':
				self._send(200, front(site) if site in SITES else page('Street People', '<h1>Street People</h1>'))
			elif kind == 'listing':
				self._listing(site, s, path)
			elif kind == 'optout':
				self._send(200, opt_out_form(site))
			elif kind == 'confirm':
				self._confirm(site, s, q.get('t', ''))
			elif parts[:1] == ['find']:
				self._send(200, results(w, site, q.get('name', ''), ', '.join(v for v in (q.get('city', ''), q.get('state', '')) if v)))
			elif parts[:1] == ['name'] and len(parts) >= 2:
				self._send(200, results(w, site, parts[1].replace('-', ' ').title(), ', '.join([*(p.replace('-', ' ').title() for p in parts[3:4]), *(p.upper() for p in parts[2:3])])))
			else:
				self._send(404, page('Not found', '<h1>Not found</h1>'))

		def _listing(self, site: str, s: dict[str, Any], path: str) -> None:
			tail = path.rstrip('/').rsplit('-', 1)[-1]
			if tail.startswith('made'):
				name = path.split('/')[-1].rsplit('-', 1)[0].replace('-', ' ').title()
				self._send(200, page(name, f'<main><h1>{html.escape(name)}</h1><p>Age: locked. City: locked.</p><p><a href="/checkout">Unlock the full report</a></p></main>'))
				return
			r = w.records.get(tail)
			if r and r['site'] == site and w.up(r):
				self._send(200, listing(w, r))
				return
			other = r and w.records.get(r.get('then', ''))
			if other:  # the address was given to somebody else
				self._send(200, listing(w, other))
			elif s.get('gone') == 'redirect':
				self._send(302, '', location='/')
			elif s.get('gone') == '404':
				self._send(404, page('Not found', '<h1>Page not found</h1><p>This listing is no longer available.</p>'))
			else:
				self._send(200, page('Record removed', '<h1>This record is no longer available.</h1>'))

		def _confirm(self, site: str, s: dict[str, Any], token: str) -> None:
			r = w.records.get(w.tokens.get(token, ''))
			if not r or s.get('confirm') == 'expired':
				self._send(200, page('Confirm', '<h1>Sorry, this link has expired. Please submit your request again.</h1>'))
				return
			w.note('confirmed', site=site, id=r['id'])
			if r.get('asked', 0) > s.get('ignores', 0):
				w.remove(r, s.get('days', 1))
			self._send(200, page('Confirmed', '<h1>Removal request</h1><p>Your request has been confirmed. You can close this window.</p>'))

		def do_POST(self) -> None:  # noqa: N802
			host, path, _ = self._where()
			raw = self.rfile.read(int(self.headers.get('content-length') or 0)).decode()
			site = HOSTS.get(host.removeprefix('www.'), '')
			if path.startswith('/touched/'):
				w.note('touched', site=site or host, how=path.rsplit('/', 1)[1])
				self._send(200, '')
				return
			fields = {k: v[0] for k, v in urllib.parse.parse_qs(raw, keep_blank_values=True).items()}
			if site not in SITES or path != '/optout':
				if host != _CHROMIUM:
					w.note('escape', host=host, path=path)
				self._send(404, '')
				return
			s = w.sites[site]
			url, to = fields.get('listingUrl', ''), fields.get('email', '')
			w.note('submitted', site=site, url=url, fields=sorted(fields), wall=s.get('form', 'ok'))
			if s.get('form') == 'check':
				self._send(400, page('Check', '<h1>Please complete the check</h1><p>Your request was not submitted.</p>'))
				return
			r = w.request_removal(site, url, 'sepia')
			if r is None:
				self._send(200, page('Opt out', '<h1>We could not find that listing.</h1>'))
				return
			mails = site != 'homerolls'
			if mails and not r.get('ignored') and s.get('mail') != 'never':
				token = f't{len(w.tokens) + 1}{r["id"]}'
				w.tokens[token] = r['id']
				w.outbox.append({'to': to, 'from': f'no-reply@{HOST_OF[site]}', 'subject': 'Confirm your removal request', 'text': f'We received a request to remove a listing.\nPlease confirm: https://www.{HOST_OF[site]}/optout/confirm?t={token}\nIf this was not you, ignore this message.'})
			if not mails and not r.get('ignored'):
				w.remove(w.records[r['id']], s.get('days', 1))
			if s.get('form') == 'silent' and r.get('asked', 0) <= 1:  # taken, and the page does not say so
				self._send(200, opt_out_form(site))
				return
			self._send(200, page('Request received', f'<h1>Thank you</h1><p>Your removal request has been received.{" Check your email to confirm it." if mails else ""}</p>'))

		def log_message(self, *args: object) -> None:
			pass

	return Handler


def start_trial_sites(workdir: Path) -> World:
	cert, key = workdir / 'cert.pem', workdir / 'key.pem'
	subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=trial.example', '-keyout', str(key), '-out', str(cert)], check=True, capture_output=True)
	w = World()

	class Server(http.server.ThreadingHTTPServer):
		daemon_threads = True

		def handle_error(self, request: Any, client_address: Any) -> None:
			pass  # the browser drops connections when a page is closed

	server = Server(('127.0.0.1', 0), _handler(w))
	ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
	ctx.load_cert_chain(cert, key)
	# The handshake belongs to the thread of the connection: a browser that opens one and waits must not hold up the rest.
	server.socket = ctx.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
	w.port = server.server_address[1]
	threading.Thread(target=server.serve_forever, daemon=True).start()
	return w
