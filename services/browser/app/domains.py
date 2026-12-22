"""Where the browser may navigate: the form's registrable domain, the privacy vendors and the CAPTCHA widgets."""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse

import tldextract

# Same list as PRIVACY_VENDORS in packages/core/src/mail.ts. Keep in sync.
PRIVACY_VENDORS = ['onetrust.com', 'trustarc.com', 'transcend.io', 'ketch.com', 'osano.com', 'privacy-center.org']

# Hosts the CAPTCHA widgets load from or navigate their frames to. Sub-resources and iframes load regardless; these
# matter when a challenge opens its own page or tab.
CAPTCHA_PATTERNS = [
	'*.hcaptcha.com',
	'https://www.google.com/recaptcha/*',
	'https://recaptcha.google.com/*',
	'*.recaptcha.net',
	'challenges.cloudflare.com',
]

# Offline public-suffix list (the one bundled with tldextract): no network fetch at runtime.
_extract = tldextract.TLDExtract(suffix_list_urls=(), cache_dir=None)


def registrable_domain(url: str) -> str:
	"""`https://optout.www.example.co.uk/x` -> `example.co.uk`. IPs and single-label hosts come back as they are."""
	host = (urlparse(url).hostname or '').lower()
	if not host:
		raise ValueError(f'no host in {url!r}')
	try:
		ipaddress.ip_address(host)
		return host
	except ValueError:
		pass
	parts = _extract(host)
	if parts.domain and parts.suffix:
		return f'{parts.domain}.{parts.suffix}'
	return host


def allowed_domains(url: str) -> list[str]:
	"""Patterns for Browser Use's `allowed_domains` (its SecurityWatchdog enforces them on every navigation)."""
	base = registrable_domain(url)
	patterns = [base] if _is_ip_or_single_label(base) else [f'*.{base}']
	patterns += [f'*.{v}' for v in PRIVACY_VENDORS]
	patterns += CAPTCHA_PATTERNS
	return patterns


def host_allowed(url: str, form_url: str) -> bool:
	"""Our own check of a final URL, independent of Browser Use's matcher."""
	parsed = urlparse(url)
	if parsed.scheme not in ('http', 'https'):
		return url in ('about:blank', '')
	host = (parsed.hostname or '').lower()
	roots = [registrable_domain(form_url), *PRIVACY_VENDORS]
	return any(host == r or host.endswith('.' + r) for r in roots)


def search_allowed_domains(domains: list[str]) -> list[str]:
	"""Patterns for a people-search job: the site's own domains and the CAPTCHA widgets. No privacy vendors: a search
	has no business there."""
	patterns = [d if _is_ip_or_single_label(d) else f'*.{d}' for d in domains]
	return patterns + CAPTCHA_PATTERNS


def on_domains(url: str, domains: list[str]) -> bool:
	"""True when the url is http(s) on one of `domains` (or a subdomain)."""
	parsed = urlparse(url)
	if parsed.scheme not in ('http', 'https'):
		return False
	host = (parsed.hostname or '').lower()
	return any(host == d or host.endswith('.' + d) for d in domains)


def _is_ip_or_single_label(host: str) -> bool:
	try:
		ipaddress.ip_address(host)
		return True
	except ValueError:
		return '.' not in host


def resolves_privately(url: str) -> bool:
	"""True when the host is, or resolves to, an address that is not on the public internet (loopback, private network,
	cloud metadata). A host that does not resolve is not private: the visit simply fails."""
	host = urlparse(url).hostname or ''
	try:
		found = {info[4][0] for info in socket.getaddrinfo(host, None)}
	except (OSError, UnicodeError):
		return False
	return any(not ipaddress.ip_address(a.split('%', 1)[0]).is_global for a in found)
