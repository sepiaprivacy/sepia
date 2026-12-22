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


CARD = '<div class="card"><h2>{name}</h2><p>Age {age}</p><p>{place}</p><a href="{href}">{label}</a></div>'


async def read(monkeypatch, pg, body: str):
	async def evaluate(session, expression):
		return await session.pg.evaluate(expression)

	async def no_check(session):
		return False

	monkeypatch.setattr(results, 'evaluate', evaluate)
	monkeypatch.setattr(results, 'challenge_present', no_check)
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
