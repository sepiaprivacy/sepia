"""Reading a results page in code: which boxes are people, and what they say."""

from __future__ import annotations

import pytest

from app import results
from app.models import SearchRequest
from tests.test_browser_choice import INPUTS, Session, page  # noqa: F401


def test_reads_age_places_and_relatives():
	c = results.parse_card('https://people.example/p/1', 'Jane Q Public, Age 38\nLives in Oakland, CA\nUsed to live in San Luis Obispo, California\nRelated to\nRiley Public, Sam Doe\nView details', 'Jane Public')
	assert (c.name, c.age, c.locations) == ('Jane Q Public', 38, ['Oakland, CA', 'San Luis Obispo, CA'])
	assert c.relatives == ['Riley Public', 'Sam Doe']


@pytest.mark.parametrize('text', ['Jane Public', 'Find Jane Public now! 50% off', 'Jane Public (1,204 matches)'])
def test_a_link_with_no_age_or_place_is_not_a_person(text):
	assert results.parse_card('https://people.example/x', text, 'Jane Public') is None


# Somebody else's record that happens to hold both words of the searched name. None of these is John Smith's card.
@pytest.mark.parametrize('what,text', [
	('his wife, who lists him as a relative', 'Mary Smith, Age 39\nCanton, OH\nRelatives: John Smith, Ann Smith\nView Details'),
	('a neighbour on a street with his surname', 'John Williams, Age 52\n14 Smith Rd, Canton, OH\nView Details'),
	('a neighbour, the street on the same line', 'John Williams Smith Rd\nAge 52, Canton, OH'),
	('a couple', 'John and Mary Smith\nAge 39, Canton, OH'),
	('his son with another first name, father named after "related to"', 'Jake Smith, Age 12, Canton, OH\nMay be related to\nJohn Smith'),
	('an associate list', 'Carl Jones, Age 40, Canton, OH\nAssociates: John Smith'),
	('a longer first name', 'Johnathan Smith, Age 40, Canton, OH'),
	('a longer surname', 'John Smithson, Age 40, Canton, OH'),
])
def test_somebody_elses_card_is_never_filed_under_the_searched_name(what, text):
	assert results.parse_card('https://people.example/p/9', text, 'John Smith', 'View Details') is None, what


@pytest.mark.parametrize('text,link,shown', [
	('SMITH, JOHN B\nAge 39\nCanton, OH', 'View Details', 'SMITH, JOHN B'),
	('John B. Smith Jr\nAge 39\nCanton, OH', '', 'John B. Smith Jr'),
	('Age 39 Canton, OH\nRelatives: Mary Smith', 'John Smith', 'John Smith'),
	('Mr John Michael Smith, 39 years old, lives in Canton, OH', '', 'John Michael Smith'),
])
def test_the_name_is_shown_exactly_as_the_site_printed_it(text, link, shown):
	c = results.parse_card('https://people.example/p/1', text, 'John Smith', link)
	assert c is not None and c.name == shown and c.age == 39 and c.locations == ['Canton, OH']


def test_a_hyphenated_or_two_word_surname_is_one_surname():
	c = results.parse_card('https://people.example/p/2', 'Mary Smith-Jones, Age 41\nCanton, OH', 'Mary Smith-Jones')
	assert c is not None and c.name == 'Mary Smith-Jones'
	assert results.card('https://people.example/p/2', 'Maria de la Cruz, Age 41\nCanton, OH', 'maria', 'de la cruz').name == 'Maria de la Cruz'
	# Half the surname is somebody else, as far as plain code can tell: the matcher may ask about it, the reader does not guess.
	assert results.parse_card('https://people.example/p/2', 'Mary Jones, Age 41\nCanton, OH', 'Mary Smith-Jones') is None


def test_a_relatives_age_and_city_are_not_the_persons_own():
	c = results.parse_card('https://people.example/p/3', 'John Smith\nCanton, OH\nRelatives: Mary Smith, Age 67, Akron, OH', 'John Smith')
	assert (c.age, c.locations, c.relatives) == (None, ['Canton, OH'], ['Mary Smith'])


def test_a_box_that_mixes_two_people_is_dropped():
	assert results.parse_card('https://people.example/p/4', 'John Smith, Age 39, Canton, OH\nJohn Smith, Age 71, Canton, OH', 'John Smith') is None


CARD = '<div class="card"><h2>{name}</h2><p>Age {age}</p><p>{place}</p><a href="{href}">{label}</a></div>'


async def read(monkeypatch, pg, body: str):
	async def evaluate(session, expression):
		return await session.pg.evaluate(expression)

	async def cleared(session, **kw):
		return True

	monkeypatch.setattr(results, 'evaluate', evaluate)
	monkeypatch.setattr(results, 'challenge_cleared', cleared)
	monkeypatch.setattr(results, '_WAIT_SECONDS', 1)
	pg.html = f'<nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav><main>{body}</main>'
	await pg.goto('https://people.example/')
	return await results.read_results(Session(pg), SearchRequest(url='https://people.example/', domains=['people.example'], inputs=INPUTS))


async def test_reads_the_people_on_a_page_nearest_first(monkeypatch, page):  # noqa: F811
	found = await read(monkeypatch, page, ''.join([
		CARD.format(name='Jane Public', age=71, place='Austin, TX', href='/p/austin', label='View Jane Public'),
		CARD.format(name='Jane Q Public', age=38, place='Oakland, CA', href='/p/oakland', label='Jane Q Public'),
		CARD.format(name='John Other', age=50, place='Oakland, CA', href='/p/other', label='John Other'),
		CARD.format(name='Jane Public', age=40, place='Oakland, CA', href='https://ads.example/jane', label='Jane Public'),
		CARD.format(name='Jane Public', age=40, place='Fresno, CA', href='/checkout/jane', label='Jane Public'),
	]))
	assert [(c.listing_url, c.age) for c in found] == [('https://people.example/p/oakland', 38), ('https://people.example/p/austin', 71)]


async def test_finds_nothing_rather_than_guess(monkeypatch, page):  # noqa: F811
	assert await read(monkeypatch, page, '<p>We found 12 people named Jane Public. Unlock the report.</p><a href="/unlock">See Jane Public</a>') == []


async def test_autocomplete_suggestions_are_not_people(monkeypatch, page):  # noqa: F811
	suggestions = '<header><form><input name="q"><ul><li>Jane Public</li><li>Jane Publican</li></ul><ul><li>Oakland, CA</li></ul></form><a href="/contact">Contact</a><a href="/privacy">View our policy</a></header>'
	assert await read(monkeypatch, page, suggestions) == []


async def test_a_button_to_the_details_counts_as_the_listing(monkeypatch, page):  # noqa: F811
	found = await read(monkeypatch, page, CARD.format(name='Jane Q Public', age=38, place='Oakland, CA', href='/r/8821', label='View Details'))
	assert [c.listing_url for c in found] == ['https://people.example/r/8821']


async def test_cards_whose_names_are_not_links_stay_separate(monkeypatch, page):  # noqa: F811
	# Plain-text names and one "View Details" each: the old reader let a box grow over its neighbours and mixed them.
	found = await read(monkeypatch, page, '<div class="list">' + ''.join([
		CARD.format(name='Jane Public', age=38, place='Oakland, CA', href='/r/1', label='View Details'),
		CARD.format(name='Jane Public', age=71, place='Austin, TX', href='/r/2', label='View Details'),
		CARD.format(name='Riley Public', age=40, place='Oakland, CA', href='/r/3', label='View Details'),
	]) + '</div>')
	assert [(c.listing_url, c.name, c.age, c.locations) for c in found] == [
		('https://people.example/r/1', 'Jane Public', 38, ['Oakland, CA']),
		('https://people.example/r/2', 'Jane Public', 71, ['Austin, TX']),
	]


async def test_a_relatives_card_that_lists_the_person_is_not_theirs(monkeypatch, page):  # noqa: F811
	wife = '<div class="card"><h2>Riley Public</h2><p>Age 40</p><p>Oakland, CA</p><p>Relatives: Jane Public</p><a href="/r/7">View Details</a></div>'
	assert await read(monkeypatch, page, wife) == []


async def test_reads_last_name_first_and_hyphenated_surnames(monkeypatch, page):  # noqa: F811
	found = await read(monkeypatch, page, CARD.format(name='PUBLIC, JANE Q', age=38, place='Oakland, CA', href='/r/8', label='View Details'))
	assert [c.name for c in found] == ['PUBLIC, JANE Q']


def test_a_buttons_label_is_not_a_relative():
	c = results.parse_card('https://people.example/p/1', 'Jane Public, Age 38\nOakland, CA\nRelated to\nRiley Public, Thomas More\nView Details\nOpen Report', 'Jane Public')
	assert c.relatives == ['Riley Public', 'Thomas More']
