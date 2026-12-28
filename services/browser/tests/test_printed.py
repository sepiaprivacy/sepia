"""A model's report of a results page is held against what the page printed."""

from __future__ import annotations

from app.printed import PrintedPage, add_page, keep_printed, left_out
from app.search import CandidateReport

ROW = 'Jane Public\nYears: 38\nOakland CA\nKin: Riley Public\n(510) 555-0100'
PAGE = PrintedPage('https://people.example/find?q=jane', 'Two records\n' + ROW + '\nJane Public\nYears: 71\nAustin TX', (
	('https://people.example/r/a1?from=list', ROW, 'Jane Public'), ('https://people.example/r/b2', 'Jane Public\nYears: 71\nAustin TX', 'Jane Public'), ('https://people.example/help', 'Help with Jane Public', 'Help with Jane Public')))


def told(url: str, **over) -> CandidateReport:
	return CandidateReport(**{'listing_url': url, 'name': 'Jane Public', 'age': 38, 'locations': ['Oakland, CA'], 'relatives': ['Riley Public'], 'phones': ['510-555-0100'], **over})


def test_what_stands_beside_the_link_is_kept():
	kept = keep_printed(told('/r/a1?from=list'), PAGE.url, [PAGE])
	assert kept and kept.listing_url == 'https://people.example/r/a1?from=list'
	assert (kept.age, kept.locations, kept.relatives, kept.phones) == (38, ['Oakland, CA'], ['Riley Public'], ['510-555-0100'])


def test_facts_of_another_row_and_invented_ones_are_dropped():
	kept = keep_printed(told('https://people.example/r/b2', locations=['Austin, TX', 'Reno, NV', 'Austin, NV']), PAGE.url, [PAGE])
	assert kept and (kept.age, kept.locations, kept.relatives, kept.phones) == (None, ['Austin, TX', 'Austin'], [], [])


def test_an_address_no_page_linked_to_is_no_listing():
	assert keep_printed(told('/r/made-up'), PAGE.url, [PAGE]) is None
	assert keep_printed(told('/help', name='Orla Tarrow'), PAGE.url, [PAGE]) is None  # a link, and nobody of that name beside it
	assert keep_printed(told('/r/a1?from=list'), PAGE.url, []) is None


def test_an_address_the_model_saw_cut_off_is_completed_only_when_it_is_clear():
	assert keep_printed(told('https://people.example/r/a1?fr...'), PAGE.url, [PAGE]).listing_url.endswith('?from=list')
	assert keep_printed(told('https://people.example/r/...'), PAGE.url, [PAGE]) is None


def test_the_listing_page_itself_counts_and_pages_are_kept_once():
	own = PrintedPage('https://people.example/r/c3', 'Jane Public, 38, Oakland, California', ())
	assert keep_printed(told(own.url), PAGE.url, [PAGE, own]).locations == ['Oakland, CA']
	pages: list[PrintedPage] = []
	for p in (own, own, None, PAGE):
		add_page(pages, p)
	assert pages == [own, PAGE]


def test_a_listing_the_model_did_not_mention_is_added_with_what_is_beyond_doubt():
	more = left_out('Jane', 'Public', [PAGE], [told('https://people.example/r/a1?from=list')])
	assert [(c.listing_url, c.name, c.age) for c in more] == [('https://people.example/r/b2', 'Jane Public', None)]
	assert left_out('Jane', 'Public', [PAGE], [told('https://people.example/r/a1?from=list'), told('https://people.example/r/b2')]) == []
	assert left_out('Orla', 'Tarrow', [PAGE], []) == []
