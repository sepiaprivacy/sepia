"""A tiny local data-broker site for tests and manual runs: privacy forms, a confirmation page, an hCaptcha form."""

from __future__ import annotations

import html
import http.server
import threading
import urllib.parse
from dataclasses import dataclass, field

# hCaptcha's published test keys: the widget always passes and returns this token.
HCAPTCHA_TEST_SITEKEY = '10000000-ffff-ffff-ffff-000000000001'
HCAPTCHA_TEST_TOKEN = '10000000-aaaa-bbbb-cccc-000000000001'

_STYLE = '<style>body{font-family:sans-serif;max-width:640px;margin:40px auto}label{display:block;margin:12px 0}input,textarea{width:100%;padding:6px}</style>'

FORM = f"""<!doctype html><html><head><title>Acme Data - Privacy request</title>{_STYLE}</head><body>
<h1>Acme Data privacy request</h1>
<p>Use this form to ask us to delete your personal information.</p>
<form action="/submit" method="post">
  <label>Full name <input name="fullName" required></label>
  <label>Email address <input name="email" type="email" required></label>
  <label>Your request <textarea name="requestText" rows="4"></textarea></label>
  <button type="submit">Submit request</button>
</form></body></html>"""

FORM_DOB = f"""<!doctype html><html><head><title>Acme Data - Verify identity</title>{_STYLE}</head><body>
<h1>Acme Data privacy request</h1>
<form action="/submit" method="post">
  <label>Full name <input name="fullName" required></label>
  <label>Date of birth (required) <input name="dob" required placeholder="YYYY-MM-DD"></label>
  <button type="submit">Submit request</button>
</form></body></html>"""

FORM_HCAPTCHA = f"""<!doctype html><html><head><title>Acme Data - Privacy request</title>{_STYLE}
<script src="https://js.hcaptcha.com/1/api.js" async defer></script></head><body>
<h1>Acme Data privacy request</h1>
<form action="/submit" method="post">
  <label>Full name <input name="fullName" required></label>
  <label>Email address <input name="email" type="email" required></label>
  <label>Your request <textarea name="requestText" rows="4"></textarea></label>
  <div class="h-captcha" data-sitekey="{HCAPTCHA_TEST_SITEKEY}"></div>
  <button type="submit">Submit request</button>
</form></body></html>"""

# The form comes back unchanged after submitting: no confirmation, nothing that proves the request was taken.
FORM_SILENT = f"""<!doctype html><html><head><title>Acme Data - Privacy request</title>{_STYLE}</head><body>
<h1>Acme Data privacy request</h1>
<form action="/submit-silent" method="post">
  <label>Full name <input name="fullName" required></label>
  <label>Email address <input name="email" type="email" required></label>
  <button type="submit">Submit request</button>
</form></body></html>"""

# The form comes back with what was typed still in its fields and nothing else: a failed validation, as many sites show
# it. The only "new" things on the page are the typed values, which are attributes, never visible text.
def form_echo(fields: dict[str, str] | None = None) -> str:
	fields = fields or {}
	value = lambda name: html.escape(fields.get(name, ''), quote=True)  # noqa: E731
	return f"""<!doctype html><html><head><title>Acme Data - Privacy request</title>{_STYLE}</head><body>
<h1>Acme Data privacy request</h1>
<form action="/submit-echo" method="post" aria-label="Privacy request form for residents">
  <label>Full name <input name="fullName" required placeholder="Your full legal name" value="{value('fullName')}"></label>
  <label>Email address <input name="email" type="email" required placeholder="you@example.com" value="{value('email')}"></label>
  <label>Your request <textarea name="requestText" rows="4" aria-label="Describe what you are asking for">{html.escape(fields.get('requestText', ''))}</textarea></label>
  <button type="submit">Submit request</button>
</form></body></html>"""


FORM_SELECT = f"""<!doctype html><html><head><title>Acme Data - Privacy request</title>{_STYLE}</head><body>
<h1>Acme Data privacy request</h1>
<form action="/submit" method="post">
  <label>Full name <input name="fullName" required></label>
  <label>State <select name="state" required><option value="">Choose</option><option>California</option><option>Texas</option></select></label>
  <label>Request type <select name="requestType"><option value="">Choose</option><option>Delete my personal information</option><option>Access my data</option></select></label>
  <button type="submit">Submit request</button>
</form></body></html>"""

# Pages behind a "confirm your request" link in an email.
CONFIRM = f"""<!doctype html><html><head><title>Acme Data</title>{_STYLE}</head><body>
<h1>Acme Data privacy centre</h1><p>Your request has been confirmed. You can close this window.</p></body></html>"""

CONFIRM_BUTTON = f"""<!doctype html><html><head><title>Acme Data</title>{_STYLE}</head><body>
<h1>Acme Data privacy centre</h1><p>One more step: press the button to finish.</p>
<form action="/confirmed" method="post"><button type="submit">Confirm my request</button></form></body></html>"""

CONFIRM_EXPIRED = f"""<!doctype html><html><head><title>Acme Data</title>{_STYLE}</head><body>
<h1>Acme Data privacy centre</h1><p>Sorry, this link has expired. Please submit your request again.</p></body></html>"""

# Bad news with a polite footer: the link is dead, whatever the last line says.
CONFIRM_EXPIRED_THANKS = f"""<!doctype html><html><head><title>Acme Data</title>{_STYLE}</head><body>
<h1>Acme Data privacy centre</h1><p>Sorry, this link has expired.</p>
<footer><p>Thank you for visiting Acme Data. Your request has been received by our team in the past.</p></footer></body></html>"""

# A page that embeds another origin's form, the way a privacy vendor's widget is embedded. `{{frame}}` is filled in by
# the test with the same server under its other host name, which the browser treats as another site.
EMBEDS_FRAME = f"""<!doctype html><html><head><title>Acme Data</title>{_STYLE}</head><body>
<h1>Acme Data privacy centre</h1><iframe src="FRAME_SRC" width="600" height="300" title="Vendor widget title"></iframe></body></html>"""

FRAME_INNER = f"""<!doctype html><html><head><title>Vendor</title>{_STYLE}</head><body>
<p>Vendor says your request is in the queue.</p>
<input name="note" placeholder="Vendor placeholder words" value="Vendor typed value" aria-label="Vendor aria words"></body></html>"""

# A tiny people-search site: a search form, a results page, listing pages and an opt-out page a search must never use.
PEOPLE_SEARCH = f"""<!doctype html><html><head><title>Acme People - Search</title>{_STYLE}</head><body>
<h1>Find anyone</h1>
<form action="/people/results" method="get">
  <label>Name <input name="name" required></label>
  <label>State <input name="state"></label>
  <button type="submit">Search</button>
</form>
<p><a href="/optout">Remove my info</a></p></body></html>"""

PEOPLE_RESULTS = f"""<!doctype html><html><head><title>Acme People - Results</title>{_STYLE}</head><body>
<h1>2 results for Jane Q Public</h1>
<div class="card"><h2><a href="/person/jane-q-public-oakland-ca">Jane Q Public, 38</a></h2>
  <p>Lives in Oakland, CA. Used to live in Portland, OR.</p><p>Related to: Riley Public</p></div>
<div class="card"><h2><a href="/person/jane-public-austin-tx">Jane Public, 71</a></h2>
  <p>Lives in Austin, TX.</p></div>
<p><a href="/optout">Remove my info</a> · <a href="/checkout?report=1">Full report $1</a></p></body></html>"""


def _people_page(body: str, title: str = 'Acme People') -> str:
	return f'<!doctype html><html><head><title>{title}</title>{_STYLE}</head><body>{body}</body></html>'


# What people-search sites answered in a real audit, with a made-up name: a plain "not found", the same beside an
# embedded CAPTCHA widget, a human check, a refusal, and a page that merely shows nothing.
PEOPLE_NONE = _people_page('<h1>We didn\'t find <b>Jane Public</b>.</h1><p>Check the spelling and search again.</p>')
PEOPLE_NONE_WIDGET = _people_page('<p>No Result for <span>"Jane Public"</span></p><div class="g-recaptcha" style="width:304px;height:78px"></div>')
PEOPLE_CHECK = _people_page('<h1>people.example</h1>'
	'<p>Verify you are human by completing the action below.</p><p>people.example needs to review the security of your connection before proceeding.</p>')
PEOPLE_RESULTS_WIDGET = PEOPLE_RESULTS.replace('</body>', '<div class="g-recaptcha" style="width:304px;height:78px"></div></body>')
PEOPLE_REFUSED = _people_page('<h1>Access denied</h1><p>Contact the site owner.</p>')
PEOPLE_EMPTY = _people_page('<h1>Acme People</h1><p>Search millions of records.</p>')

# "No results", and people of that name all the same: in other states, with a bare age, on buttons.
_NONE = '<p>No results for Jane Public</p>'
PEOPLE_NONE_STATES = _people_page(_NONE + ''.join(f'<a href="/r/{i}"><div>{n}</div><div>{s}</div><div>View Report</div></a>' for i, (n, s) in enumerate([('Jane Public', 'Virginia'), ('Jane B Public', 'Texas')])))
PEOPLE_NONE_AGE = _people_page(_NONE + '<a href="/r/1"><div>Jane Public</div><div>38</div><div>Virginia</div></a>')
PEOPLE_NONE_BUTTONS = _people_page(_NONE + '<button>Jane Public, age 38, Austin, TX</button>')
PEOPLE_OTHER_WORDS = _people_page('<p>Nobody by that name in our files.</p><h2>Contact us</h2><div class="g-recaptcha" style="width:304px;height:78px"></div>')


def _listing(name: str, age: int, place: str) -> str:
	return (f'<!doctype html><html><head><title>{name} - Acme People</title>{_STYLE}</head><body>'
		f'<h1>{name}</h1><p>Age {age}</p><p>{place}</p></body></html>')


OPT_OUT = f"""<!doctype html><html><head><title>Acme People - Opt out</title>{_STYLE}</head><body>
<h1>Opt out</h1><form action="/optout" method="post"><label>Listing URL <input name="listingUrl"></label>
<label>Email <input name="email"></label><button type="submit">Remove</button></form></body></html>"""

# An opt-out that makes you choose: two people with the name, each with its own remove button.
OPT_OUT_CHOOSE = f"""<!doctype html><html><head><title>Acme People - Which record?</title>{_STYLE}</head><body>
<h1>Choose the record to remove</h1>
<form action="/optout-choose" method="post">
<div class="card"><h2><a href="/person/jane-q-public-oakland-ca">Jane Q Public, 38</a></h2>
  <p>Lives in Oakland, CA.</p><p>Related to: Riley Public</p>
  <button type="submit" name="record" value="oakland">Remove this record</button></div>
<div class="card"><h2><a href="/person/jane-public-austin-tx">Jane Public, 71</a></h2>
  <p>Lives in Austin, TX.</p>
  <button type="submit" name="record" value="austin">Remove this record</button></div>
</form></body></html>"""

# A fake human check. `/challenge` clears itself after a moment (title and widget both go away), so a `wait_for_person`
# call returns; `/challenge-stuck` never clears, so the wait times out.
CHALLENGE = f"""<!doctype html><html><head><title>Just a moment...</title>{_STYLE}</head><body>
<div id="challenge"><h1>Checking your browser before accessing this site.</h1>
  <div class="cf-turnstile">Verifying you are human...</div></div>
<div id="content" style="display:none"><h1>Verified</h1><p>You may continue.</p></div>
<script>setTimeout(function () {{
  var c = document.getElementById('challenge');
  if (c) c.remove();
  document.title = 'Verified';
  var k = document.getElementById('content');
  if (k) k.style.display = 'block';
}}, 600);</script></body></html>"""

CHALLENGE_STUCK = f"""<!doctype html><html><head><title>Attention Required! | Cloudflare</title>{_STYLE}</head><body>
<h1>Checking your browser before accessing this site.</h1>
<div class="cf-turnstile">Verifying you are human...</div></body></html>"""

# reCAPTCHA v3 badge only: a small fixed badge and a hidden widget. This is NOT a human check.
RECAPTCHA_BADGE = f"""<!doctype html><html><head><title>Acme Data - Privacy request</title>{_STYLE}</head><body>
<h1>Acme Data privacy request</h1>
<div class="g-recaptcha" style="display:none"></div>
<div class="grecaptcha-badge" style="position:fixed;right:0;bottom:0;width:70px;height:60px">protected by reCAPTCHA</div>
<p>No challenge is shown here.</p></body></html>"""

PAGES = {
	'/form': FORM, '/form-dob': FORM_DOB, '/form-hcaptcha': FORM_HCAPTCHA, '/form-silent': FORM_SILENT, '/form-select': FORM_SELECT,
	'/form-echo': form_echo(),
	'/confirm': CONFIRM, '/confirm-button': CONFIRM_BUTTON, '/confirm-expired': CONFIRM_EXPIRED, '/confirm-expired-thanks': CONFIRM_EXPIRED_THANKS,
	'/frame-inner': FRAME_INNER,
	'/challenge': CHALLENGE, '/challenge-stuck': CHALLENGE_STUCK, '/badge': RECAPTCHA_BADGE,
	'/people/none': PEOPLE_NONE, '/people/none-widget': PEOPLE_NONE_WIDGET, '/people/check': PEOPLE_CHECK, '/people/results-widget': PEOPLE_RESULTS_WIDGET, '/people/refused': PEOPLE_REFUSED, '/people/empty': PEOPLE_EMPTY,
	'/people/none-states': PEOPLE_NONE_STATES, '/people/none-age': PEOPLE_NONE_AGE, '/people/none-buttons': PEOPLE_NONE_BUTTONS, '/people/other-words': PEOPLE_OTHER_WORDS,
	'/people': PEOPLE_SEARCH, '/people/results': PEOPLE_RESULTS, '/optout': OPT_OUT, '/optout-choose': OPT_OUT_CHOOSE,
	'/person/jane-q-public-oakland-ca': _listing('Jane Q Public', 38, 'Oakland, CA'),
	'/person/jane-public-austin-tx': _listing('Jane Public', 71, 'Austin, TX'),
}


@dataclass
class Submission:
	path: str
	fields: dict[str, str]


@dataclass
class FixtureSite:
	base_url: str
	submissions: list[Submission] = field(default_factory=list)
	visits: list[str] = field(default_factory=list)
	_server: http.server.ThreadingHTTPServer | None = None

	def close(self) -> None:
		if self._server:
			self._server.shutdown()
			self._server.server_close()


def start_fixture_site(host: str = '127.0.0.1', port: int = 0) -> FixtureSite:
	site = FixtureSite(base_url='')

	class Handler(http.server.BaseHTTPRequestHandler):
		def _send(self, status: int, body: str) -> None:
			data = body.encode()
			self.send_response(status)
			self.send_header('content-type', 'text/html; charset=utf-8')
			self.send_header('content-length', str(len(data)))
			self.end_headers()
			self.wfile.write(data)

		def do_GET(self) -> None:  # noqa: N802
			site.visits.append(self.path)
			# A removed listing on a site that sends you back to its search page instead of saying so.
			if self.path == '/person/removed-and-redirected':
				self.send_response(302)
				self.send_header('location', '/people')
				self.end_headers()
				return
			page = PAGES.get(self.path.split('?')[0])
			if self.path.split('?')[0] == '/embeds-frame':
				# The same server by its other name: 127.0.0.1 and localhost are different sites to the browser.
				page = EMBEDS_FRAME.replace('FRAME_SRC', f'http://localhost:{self.server.server_address[1]}/frame-inner')
			if page is None:
				self._send(404, '<h1>Not found</h1>')
			else:
				self._send(200, page)

		def do_POST(self) -> None:  # noqa: N802
			length = int(self.headers.get('content-length') or 0)
			raw = self.rfile.read(length).decode()
			fields = {k: v[0] for k, v in urllib.parse.parse_qs(raw, keep_blank_values=True).items()}
			referer = urllib.parse.urlparse(self.headers.get('referer') or '').path
			site.submissions.append(Submission(path=referer, fields=fields))
			if self.path == '/submit-silent':
				self._send(200, FORM_SILENT)
				return
			if self.path == '/submit-echo':
				self._send(200, form_echo(fields))
				return
			if self.path == '/confirmed':
				self._send(200, f'<!doctype html><html><head><title>Acme Data</title>{_STYLE}</head><body>'
					'<h1>Acme Data privacy centre</h1><p>Thank you. Your request is confirmed.</p></body></html>')
				return
			if referer == '/form-hcaptcha' and not fields.get('h-captcha-response'):
				self._send(400, '<h1>Please complete the CAPTCHA</h1><p>Your request was not submitted.</p>')
				return
			ref = f'ACME-{len(site.submissions):04d}'
			name = html.escape(fields.get('fullName', ''))
			self._send(200, f'<!doctype html><html><head><title>Request received</title>{_STYLE}</head><body>'
				f'<h1>Thank you, {name}</h1><p>Your privacy request has been received. Reference number: <b>{ref}</b>.</p></body></html>')

		def log_message(self, *args: object) -> None:
			pass

	server = http.server.ThreadingHTTPServer((host, port), Handler)
	site._server = server
	site.base_url = f'http://{host}:{server.server_address[1]}'
	threading.Thread(target=server.serve_forever, daemon=True).start()
	return site


if __name__ == '__main__':
	s = start_fixture_site(port=8799)
	print(f'Fixture site on {s.base_url}: {", ".join(PAGES)}')
	threading.Event().wait()
