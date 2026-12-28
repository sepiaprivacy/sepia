"""Invented forms for the recipe tests. A test sets what each address shows and what a post to it answers."""

from __future__ import annotations

import http.server
import threading
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass, field

Fields = dict[str, str]
Page = 'str | Callable[[Fields], str]'


def html(body: str, title: str = 'Privacy request') -> str:
	return f'<!doctype html><html><head><title>{title}</title></head><body>{body}</body></html>'


def text(label: str, name: str, more: str = 'required') -> str:
	return f'<p><label>{label} <input name="{name}" {more}></label></p>'


STATES = '<p><label>State <select name="state" required><option value="">Choose</option><option>California</option><option>Nevada</option><option>Texas</option></select></label></p>'
KIND = '<p><label>Request type <select name="kind"><option value="">Choose</option><option>Delete my personal information</option><option>Access my data</option></select></label></p>'
AGREE = '<p><label><input type="checkbox" name="agree" required> I confirm that the information is accurate</label></p>'
WHO = '<fieldset><legend>Who is asking?</legend><label><input type="radio" name="who" value="1"> I am the consumer</label> <label><input type="radio" name="who" value="2"> I am an authorized agent</label></fieldset>'
SEND = '<button type="submit">Send request</button>'


def form(*parts: str, action: str = '/done', company: str = 'Acme Data', before: str = '', after: str = '') -> str:
	return html(f'{before}<h1>{company}</h1><form method="post" action="{action}"><p>Ask {company} to delete what it holds about you.</p>{"".join(parts)}{SEND}</form>{after}')


NAME, EMAIL = text('Full name', 'fullName'), text('Email address', 'email', 'type="email" required')
FULL = form(NAME, EMAIL, STATES, KIND, WHO, AGREE)


@dataclass
class Site:
	pages: dict[str, str] = field(default_factory=dict)
	answers: dict[str, Callable[[Fields], str]] = field(default_factory=dict)
	posts: list[tuple[str, Fields]] = field(default_factory=list)
	visits: list[str] = field(default_factory=list)
	port: int = 0
	server: http.server.ThreadingHTTPServer | None = None

	@property
	def base(self) -> str:
		return f'http://127.0.0.1:{self.port}'


def done(fields: Fields) -> str:
	return html(f'<h1>Thank you, {fields.get("fullName", "")}</h1><p>Your request has been received. Reference number: AC-{abs(hash(fields.get("email", ""))) % 90000 + 10000}.</p>', 'Received')


def start() -> Site:
	site = Site(answers={'/done': done})

	class Handler(http.server.BaseHTTPRequestHandler):
		def _send(self, body: str | None) -> None:
			data = (body or '<h1>Not found</h1>').encode()
			self.send_response(200 if body else 404)
			self.send_header('content-type', 'text/html; charset=utf-8')
			self.send_header('content-length', str(len(data)))
			self.end_headers()
			self.wfile.write(data)

		def do_GET(self) -> None:  # noqa: N802
			path = self.path.split('?')[0]
			site.visits.append(path)
			self._send(site.pages.get(path, '').replace('PORT', str(site.port)))

		def do_POST(self) -> None:  # noqa: N802
			raw = self.rfile.read(int(self.headers.get('content-length') or 0)).decode()
			fields = {k: v[0] for k, v in urllib.parse.parse_qs(raw, keep_blank_values=True).items()}
			path = self.path.split('?')[0]
			site.posts.append((path, fields))
			self._send(site.answers[path](fields) if path in site.answers else None)

		def log_message(self, *args: object) -> None:
			pass

	site.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
	site.port = site.server.server_address[1]
	threading.Thread(target=site.server.serve_forever, daemon=True).start()
	return site
