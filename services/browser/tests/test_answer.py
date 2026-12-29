"""What a page said: "no results" only on proof, a human check, a refusal. Made-up pages in a real browser, no network."""

from __future__ import annotations

import pytest

from app import answer
from app.answer import PageAnswer, PageView, Place
from app.models import SearchRequest
from tests.test_browser_choice import page  # noqa: F401

INPUTS = {'fullName': 'Jordan Avery Sample', 'firstName': 'Jordan', 'lastName': 'Sample', 'city': 'Canton', 'state': 'OH'}
OHIO = Place('Canton', 'OH')


def request(**inputs) -> SearchRequest:
	return SearchRequest(url='https://people.example/', domains=['people.example'], inputs={**INPUTS, **inputs})


def view(*blocks: str, **over) -> PageView:
	return PageView(**{'url': 'https://people.example/results', 'title': 'People', 'status': 200, 'blocks': tuple((b, True) for b in blocks), **over})


def kind(*blocks: str, place: Place = Place(), **over) -> str | None:
	return answer.classify(view(*blocks, **over), request(), place).kind


@pytest.mark.parametrize('said', [
	"We didn't find Jordan Sample.",
	'We didn’t find Jordan Sample',
	'We could not find people named Jordan Sample',
	'No Result for "Jordan Sample"',
	'No results found for “Jordan Sample”.',
	'0 results for Jordan Sample',
	'There are no records for Jordan Sample in our database.',
	'Sorry, we were unable to find any records for JORDAN SAMPLE.',
	'Your search for Jordan Sample returned no results.',
	'Your search for "Sample, Jordan" did not match any people.',
	'Your search - Jordan Sample - did not match any results.',
	'Jordan Sample could not be found.',
	'No results for\nJordan Sample',
	'No results for Jordan Sample. Check the spelling and try again.',
])
def test_a_sentence_that_says_nobody_of_that_name_was_found(said):
	assert kind(said) == 'none'


@pytest.mark.parametrize('said', [
	'No results found.',  # for what?
	'No results for Jordan Smith',
	'No results for Jordan Sampleton',
	'No results for Mary Jordan Sample',
	'No results for Jordan Sample Jones',
	'No results for Jordan Sample Jr',
	'No results for Jordan Avery Sample',  # narrower than what was searched
	"Didn't find Jordan Sample?",
	'If we did not find Jordan Sample, try another spelling',
	'No photos found for Jordan Sample',
	'No criminal records found for Jordan Sample',
	'No phone number found for Jordan Sample',
	'No exact matches for Jordan Sample',
	'No results for Jordan Sample, but we found 3 similar people',
	'No results for Jordan Sample in Virginia',  # the site picked a place by itself
	'No results for Jordan Sample in the last 24 hours',
	'Jordan Sample has no criminal record',
])
def test_anything_less_proves_nothing(said):
	assert kind(said) is None


def test_a_place_counts_only_when_it_was_searched():
	assert kind('No results for Jordan Sample in Canton, OH', place=OHIO) == 'none'
	assert kind('No results for Jordan Sample in Ohio', place=Place('', 'OH')) == 'none'
	assert kind('No results for Jordan Sample in Ohio') is None
	assert kind('No results for Jordan Sample in Virginia', place=OHIO) is None


NONE = 'No results for Jordan Sample'


@pytest.mark.parametrize('beside', [
	['Jordan A Sample, 38'],
	['Jordan Sample', 'Age 38'],
	['Sample, Jordan', 'Lives in Canton, OH'],
	['Jordan Sample', 'Akron, OH'],
	['We found 12 people'],
	['Showing 1 to 10'],
	['3 results for Jordan Sample'],
	['Searching public records...'],
	# The searched name, for any reason but to repeat the question.
	['Jordan Sample', 'Virginia', 'View Report'],
	['Jordan B Sample', 'Texas'],
	['Jordan Sample', '38', 'Virginia'],
	['Jordan Sample', '12 Quill St'],
	['Jordan Sample', 'View Report'],
	['Jordan Ann-Marie Lee Sample', 'Age 38'],
	['Did you mean Jordan Sample?'],
	['Results for Jordan Sample in Virginia'],
	['Results for Jordan Sample', 'Lives in Reno, NV'],
	# A count.
	['5 possible matches'],
	['Results (5)'],
	['We found one match'],
	['2 people found'],
])
def test_a_page_that_also_shows_people_or_is_still_working_is_not_an_answer(beside):
	assert kind(*beside, NONE) is None and kind(NONE, *beside) is None


def test_other_things_beside_the_answer_do_not_matter():
	assert kind('Results for Jordan Sample in Canton, OH', NONE, 'Search for anyone', 'Riley Other, 44', place=OHIO) == 'none'


@pytest.mark.parametrize('over', [{'url': 'https://elsewhere.example/'}, {'loading': True}, {'status': 503}])
def test_the_page_must_be_the_sites_own_and_complete(over):
	assert kind(NONE, **over) is None
	assert kind(NONE, status=404) == 'none'  # some sites answer "nobody" with a 404


@pytest.mark.parametrize('said', ['Verify you are human', 'Performing security verification', 'Checking if your site connection is secure', 'Press & Hold to confirm you are a human'])
def test_a_human_check(said):
	assert answer.classify(view('people.example', said), request(), Place()) == PageAnswer('captcha_failed', said, 'People')
	assert kind(said, NONE) == 'captcha_failed'  # such a page answers nothing
	assert kind(said, 'An ordinary page. ' * 100) is None  # the words alone, on a long page, are not a check
	assert kind('Checking', title='Just a moment...', status=403) == 'captcha_failed'
	# Between the site's own menu and footer: long, and still a check. With an ordinary status, or the title of a flat refusal, it is not.
	long = 'Our family trees are free for everybody. ' * 60
	assert kind(long, title='Just a moment...', status=403) == 'captcha_failed'
	assert kind(long, title='Just a moment...') is None and kind(long, title='Attention Required!', status=403) is None


def test_a_refusal():
	for said in ('Access denied', 'Sorry, you have been blocked', 'You are being rate limited', 'Too many requests'):
		assert kind(said) == 'blocked' and kind(said, NONE) == 'blocked'
	assert kind('Sorry, you have been blocked', title='Attention Required! | Cloudflare') == 'blocked'
	assert kind('Hm.', status=429) == 'blocked'


@pytest.mark.parametrize('beside', [
	['Results for Jordan Sample'],
	['You searched for “Jordan Sample”'],
	['Search results for Jordan Sample\nNo results for Jordan Sample\nTry again'],
	['Home > People > Jordan Sample'],
	["Can't find Jordan Sample?"],
	['Search 300 million records for free'],
	['Search again', 'Riley Other', '44', 'Virginia'],
	['See a sample report'],
])
def test_a_page_that_only_repeats_the_question_has_answered(beside):
	assert kind(*beside, NONE) == 'none' and kind(NONE, *beside) == 'none'


@pytest.mark.parametrize('first,last,listed', [
	('Maria', 'de la Cruz', ['Maria Cruz', 'Age 38']),
	('Maria', 'de la Cruz', ['Maria Delacruz, 38']),
	('Maria', 'Delacruz', ['Maria De La Cruz, 38']),
	('Mary', 'Smith-Jones', ['Mary Smith, 38']),
	('Mary', 'Smith-Jones', ['Mary Smithjones, 38']),
	('Sean', "O'Brien", ['Sean O Brien, 38']),
	('Robert', 'Sample', ['Bob Sample, 38']),
	('Robert', 'Sample', ['Bob Sample', 'Virginia']),
	('Robert', 'Sample', ['Bob Sample', '38']),
	('Robert', 'Sample', ['SAMPLE, BOB', 'Reno, NV']),
	('Søren', 'Sample', ['Soren Sample, 38']),
	('Łukasz', 'Sample', ['Lukasz Sample, 38']),
	('Jordan', 'Møller', ['Jordan Moeller, 38']),
	('Jordan', 'Strauß', ['J Strauss, 38']),
])
def test_somebody_listed_under_another_spelling_counts_against_nobody(first, last, listed):
	req = request(fullName=f'{first} {last}', firstName=first, lastName=last)
	none = f'No results for {first} {last}'
	assert answer.classify(view(none), req, Place()).kind == 'none'
	assert answer.classify(view(none, *listed), req, Place()).kind is None
	assert answer.classify(view(*listed, none), req, Place()).kind is None


def test_a_button_shows_people_but_never_answers():
	def look(*blocks):
		return answer.classify(PageView(url='https://people.example/', status=200, blocks=blocks), request(), Place())

	assert look((NONE, True), ('Search', None)).kind == 'none'
	assert look((NONE, True), ('Jordan Sample, age 38, Austin, TX', None)).kind is None
	assert look((NONE, None)).kind is None


def test_a_widget_alone_is_a_check_only_when_nothing_was_searched():
	assert kind(NONE, widget=True) == 'none'
	req = request()

	def widget(*blocks, sent):
		said = answer.classify(view(*blocks, widget=True), req, Place(), sent)
		return said.kind, said.text, said.why

	assert widget('people.example', sent=False) == ('captcha_failed', '', 'captcha_box')
	# It answered in words the code does not know, or lists somebody: that is a page we could not read.
	for blocks in (['Nobody by that name in our files.'], [NONE, 'Jordan Sample, 38'], ['Your search came back empty.', 'An ordinary page. ' * 100]):
		assert widget(*blocks, sent=True) == (None, '', 'captcha_box')
	assert widget('An ordinary page. ' * 20, sent=False)[0] is None


def test_only_words_that_stand_on_the_page_are_quoted():
	def said(*blocks, **over):
		a = answer.classify(view(*blocks, **over), request(), Place())
		return a.kind, a.text, a.why

	assert said('Hm.', status=403, title='People search') == ('blocked', '', 'http_status')
	assert said('Hm.', status=200, title='Access denied') == ('blocked', '', 'page_title')
	assert said('Hm.', check_form=True, title='') == ('captcha_failed', '', 'check_form')
	assert said('Hm.', title='Just a moment...') == ('captcha_failed', '', 'page_title')
	assert said('Access denied', status=403) == ('blocked', 'Access denied', None)
	assert answer.classify(view('Hm.', status=403), request(), Place()).status == 403


def test_the_name_was_sent_when_it_was_typed_or_is_in_the_address():
	assert not answer.name_sent(request(), {'state'})
	assert answer.name_sent(request(), {'fullName'})
	assert answer.name_sent(request().model_copy(update={'url': 'https://people.example/jordan-sample'}), set())


def test_only_a_place_the_site_was_asked_for_is_claimed():
	req = request()
	assert str(answer.searched_place(req, {'fullName'})) == ''
	assert str(answer.searched_place(req, {'fullName', 'state'})) == 'OH'
	assert str(answer.searched_place(req, {'place'})) == 'Canton, OH'
	assert str(answer.searched_place(req.model_copy(update={'url': 'https://people.example/jordan-sample/ohio/canton'}), set())) == 'Canton, OH'


def test_a_quote_is_short_and_safe_to_store():
	assert answer.quote('No results. Call 1-800-555-0199 \ud800\U0001f600') == 'No results. Call [number removed]'
	assert len(answer.quote('word ' * 100)) <= 200 and answer.quote('  ') is None


# ── the same in a real page ──

async def read(monkeypatch, pg, body: str) -> PageAnswer:
	async def evaluate(session, expression):
		return await session.evaluate(expression)

	monkeypatch.setattr(answer, 'evaluate', evaluate)
	monkeypatch.setattr(answer, '_LOOK_EVERY_SECONDS', 0.4)
	pg.html = f'<!doctype html><title>People</title><body>{body}'
	await pg.goto('https://people.example/')
	return await answer.read_answer(pg, request(), Place())


@pytest.mark.parametrize('body,kind,text', [
	("<h1>We didn't find <b>Jordan</b> <b>Sample</b>.</h1><input name='last' value='Sample'>", 'none', "We didn't find Jordan Sample."),
	('<div>We could not find people named <em>Jordan Sample</em></div>', 'none', 'We could not find people named Jordan Sample'),
	('<p>No Result for "Jordan Sample"</p><iframe src="https://challenges.cloudflare.com/x" width="300" height="65"></iframe>', 'none', 'No Result for "Jordan Sample"'),
	('<h1>people.example</h1><h2>Performing security verification</h2>', 'captcha_failed', 'Performing security verification'),
	('<h1>people.example</h1><p>Checking if your site connection is secure</p>', 'captcha_failed', 'Checking if your site connection is secure'),
	('<main><p>Find anyone</p></main><aside><p>No results for Jordan Sample</p></aside>', None, ''),
	('<main><p>Find anyone</p></main><div class="sidebar"><p>No results for saved searches</p></div>', None, ''),
	('<p>No results for Riley Other</p>', None, ''),
	('<p style="display:none">No results for Jordan Sample</p><p>Find anyone</p>', None, ''),
	('<div style="height:0;overflow:hidden"><p>No results for Jordan Sample</p></div><p>Find anyone</p>', None, ''),
	('<input value="No results for Jordan Sample"><p>Find anyone</p>', None, ''),
	("<div><a href='/p/1'>Jordan A Sample</a><p>Age 38</p></div><p>Didn't find who you were looking for?</p><p>No results for Jordan Sample</p>", None, ''),
	('<p>No results for Jordan Sample</p><button>Jordan Sample, age 38, Austin, TX</button>', None, ''),
	('<p>No results for Jordan Sample</p><a href="/1"><div>Jordan Sample</div><div>38</div><div>Virginia</div></a>', None, ''),
	('<nav class="breadcrumb"><a href="/">Home</a> <span>Jordan Sample</span></nav><p>No results for Jordan Sample</p><button>Search</button>', 'none', 'No results for Jordan Sample'),
	('<p>No results for Jordan Sample</p><div role="progressbar" style="height:9px">.</div>', None, ''),
])
async def test_reads_the_visible_main_text(monkeypatch, page, body, kind, text):  # noqa: F811
	said = await read(monkeypatch, page, body)
	assert (said.kind, said.text) == (kind, text)


async def test_an_answer_that_is_replaced_by_results_is_not_an_answer(monkeypatch, page):  # noqa: F811
	body = '<main id="m"><p>0 results for Jordan Sample</p></main><script>setTimeout(() => { m.innerHTML = "<p>Jordan Sample</p><p>Age 38</p>" }, 250)</script>'
	assert (await read(monkeypatch, page, body)).kind is None
