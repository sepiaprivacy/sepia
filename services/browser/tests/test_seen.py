"""The record a run says it chose is checked against what the pages really printed. The model is handed the facts of
the record to look for, so repeating them back must not count."""

from __future__ import annotations

from app.models import PickedRecord
from app.seen import ClickedBlock, PageSeen, clicked_another, clicked_block, page_seen, picked_on_page, same_name_shown, surname_of, url_key

LIST = """Choose the record to remove
John Smith, 36
Lives in Columbus, OH. Used to live in Dayton, OH.
Related to: Mary Smith
Remove this record
John Smith Sr, 71
Lives in Columbus, OH.
Related to: Mary Smith
Remove this record"""
PAGE = PageSeen(url='https://people.example/optout', text=LIST, hrefs=frozenset({url_key('https://people.example/p/john-smith-1'), url_key('https://people.example/p/john-smith-2')}))


def rec(**over) -> PickedRecord:
	return PickedRecord(**{'url': 'https://www.people.example/p/john-smith-1/', 'name': 'John Smith', 'age': 36, 'locations': ['Columbus, OH'], 'relatives': ['Mary Smith'], **over})


def test_a_record_the_page_printed_is_found():
	assert picked_on_page(rec(), [PAGE])
	assert picked_on_page(rec(url=None, locations=['Dayton, OH'], relatives=[]), [PAGE])
	assert picked_on_page(rec(name='JOHN SMITH SR', age=71, url='https://people.example/p/john-smith-2'), [PAGE])
	# A link reported the way the page wrote it.
	assert picked_on_page(rec(url='/p/john-smith-1'), [PAGE])
	assert not picked_on_page(rec(url='/p/john-smith-9'), [PAGE])
	# The record's own page counts as its link.
	own = PageSeen(url='https://people.example/p/john-smith-1', text='John Smith\nAge 36\nColumbus, OH', hrefs=frozenset())
	assert picked_on_page(rec(relatives=[]), [own])


def test_a_record_the_page_did_not_print_is_not():
	assert not picked_on_page(rec(), [])
	# The facts handed to the model, repeated back, when the page shows somebody else.
	other = PageSeen(url='https://people.example/optout', text='John Smith, 71\nLives in Reno, NV.', hrefs=PAGE.hrefs)
	assert not picked_on_page(rec(), [other])
	assert not picked_on_page(rec(age=52), [PAGE])
	assert not picked_on_page(rec(locations=['Tampa, FL']), [PAGE])
	assert not picked_on_page(rec(relatives=['Ruth Smith']), [PAGE])
	assert not picked_on_page(rec(name='John Smithson'), [PAGE])
	# A link that was on no page of the run, such as the listing link the run was given.
	assert not picked_on_page(rec(url='https://people.example/p/somebody-else'), [PAGE])
	assert not picked_on_page(rec(name='  '), [PAGE])
	# Details printed far from the name belong to another record.
	far = PageSeen(url='https://people.example/optout', text='John Smith\n' + 'x ' * 600 + '\n36 Columbus Mary Smith', hrefs=PAGE.hrefs)
	assert not picked_on_page(rec(), [far])


def test_counts_the_lines_that_print_the_name():
	assert same_name_shown('John Smith', [PAGE]) == 2
	assert same_name_shown('John M Smith Jr', [PAGE]) == 2
	assert same_name_shown('John Smith', [PageSeen(url='u', text='Your request for John Smith was received.', hrefs=frozenset())]) == 1
	# The surname without the first name beside it still means a person's record may be on the page.
	assert same_name_shown('John Smith', [PageSeen(url='u', text='Results\nJohn\nSmith\nColumbus', hrefs=frozenset())]) == 1
	assert same_name_shown('John Smith', [PageSeen(url='u', text='Related to: Mary Smith', hrefs=frozenset())]) == 1
	assert same_name_shown('John Smith', [PageSeen(url='u', text='Enter your email to start.\nWe sent a link to john.k7x2@mail.example', hrefs=frozenset())]) == 0
	assert same_name_shown('John Smith', []) == 0
	assert same_name_shown('Cher', [PAGE]) == 0


def test_reads_a_snapshot_and_ignores_rubbish():
	p = page_seen({'url': 'https://people.example/x', 'text': 'John Smith', 'hrefs': ['https://WWW.people.example/p/1/#top']})
	assert p is not None and p.hrefs == frozenset({'people.example/p/1'})
	assert page_seen(None) is None and page_seen('x') is None
	assert page_seen({'url': 'u'}) == PageSeen(url='u', text='', hrefs=frozenset())


# ───────────── which record a click was in ─────────────

SON = ClickedBlock(page_url='https://people.example/optout', text='John Smith, 36\nLives in Columbus, OH.\nRelated to: Mary Smith\nRemove this record', hrefs=frozenset({'people.example/p/john-smith-1'}))
FATHER = ClickedBlock(page_url='https://people.example/optout', text='John Smith Sr, 71\nLives in Columbus, OH.\nRelated to: Mary Smith\nRemove this record', hrefs=frozenset({'people.example/p/john-smith-2'}))
WIFE = ClickedBlock(page_url='https://people.example/optout', text='Mary Smith, 35\nLives in Columbus, OH.\nRemove this record', hrefs=frozenset())
WHOLE_LIST = ClickedBlock(page_url='https://people.example/optout', text=LIST + '\n' + 'More records. ' * 40 + '\nSubmit', hrefs=PAGE.hrefs)


def test_a_click_inside_another_persons_record_gives_the_report_away():
	assert not clicked_another(rec(), [SON])
	assert not clicked_another(rec(), [SON, WHOLE_LIST])  # the record's own button, then "Submit" under the list
	assert not clicked_another(rec(), [])
	# The run pressed the father's or the wife's button and reports the son, who is also on the page.
	assert clicked_another(rec(), [FATHER])
	assert clicked_another(rec(), [SON, FATHER])
	assert clicked_another(rec(), [WIFE])
	# The link is enough to know the block, also when the model wrote it relative to the page.
	assert not clicked_another(rec(age=None, locations=[], relatives=[], name='J Smith', url='/p/john-smith-1'), [SON])
	assert clicked_another(rec(age=None, locations=[], relatives=[], name='J Smith', url='/p/john-smith-1'), [FATHER])


class Node:
	"""Stands in for Browser Use's DOM node: text of the subtree, a parent, children, attributes."""

	def __init__(self, text: str, parent: 'Node | None' = None, href: str | None = None):
		self.text, self.parent_node, self.children_nodes, self.attributes = text, parent, [], ({'href': href} if href else {})
		if parent:
			parent.children_nodes.append(self)

	def get_all_children_text(self) -> str:
		return self.text


def test_the_block_of_a_click_is_the_smallest_part_that_shows_the_surname():
	page = Node(LIST)
	card = Node('John Smith Sr, 71\nLives in Columbus, OH.\nRemove this record', page)
	Node('John Smith Sr, 71', card, href='/p/john-smith-2')
	button = Node('Remove this record', card)
	block = clicked_block(button, 'smith', 'https://people.example/optout')
	assert block is not None and block.text.startswith('John Smith Sr') and block.hrefs == frozenset({'people.example/p/john-smith-2'})
	# A click that is in nobody's record.
	assert clicked_block(Node('Accept cookies', Node('We use cookies. Accept cookies')), 'smith', 'https://people.example/') is None
	assert clicked_block(None, 'smith', 'https://people.example/') is None
	assert surname_of('John M Smith Jr') == 'smith' and surname_of('Cher') is None
