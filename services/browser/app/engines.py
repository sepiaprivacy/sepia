"""The search engines a web search may use: where a query goes, and which hosts are the engine's own.

The addresses come from another project of the same author and are used here, by their permission, under this repository's
MIT license. Which engines are used, and in what order, is the caller's setting (WEB_SEARCH_ENGINES in the API)."""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import quote


@dataclass(frozen=True)
class Engine:
	id: str
	address: str
	"""The results page, up to the encoded query."""
	domains: tuple[str, ...]
	after: str = ''

	def url(self, query: str) -> str:
		return f'{self.address}{quote(query, safe="")}{self.after}'


ENGINES: dict[str, Engine] = {
	e.id: e
	for e in (
		Engine('google', 'https://www.google.com/search?q=', ('google.com',), '&hl=en'),
		Engine('startpage', 'https://www.startpage.com/do/search?q=', ('startpage.com',)),
		Engine('duckduckgo', 'https://duckduckgo.com/?q=', ('duckduckgo.com',), '&ia=web'),
		Engine('bing', 'https://www.bing.com/search?q=', ('bing.com',)),
		Engine('brave', 'https://search.brave.com/search?q=', ('search.brave.com',), '&source=web'),
		Engine('mojeek', 'https://www.mojeek.com/search?q=', ('mojeek.com',)),
	)
}
