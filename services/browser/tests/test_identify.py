"""A people-search opt-out that makes the browser choose a record: the facts for recognising it are read-only, and the
run reports which record it chose so the caller can check it."""

from __future__ import annotations

import asyncio

from app.guard import GuardedTools
from app.models import FillRequest, FillResult
from app.prompt import FormReport, allowed_texts, build_task

VALUES = {'fullName': 'John Smith', 'email': 'john.k7x2@mail.localhost', 'city': 'Columbus', 'state': 'OH'}
IDENTIFY = {'name': 'John Smith', 'age': '36', 'places': ['Columbus, OH', 'Dayton, OH'], 'relatives': ['Mary Smith']}


def request(**over) -> FillRequest:
	return FillRequest(url='https://people.example/optout', goal='Remove one listing', values=VALUES, **over)


def test_the_task_shows_the_facts_as_read_only_and_asks_for_the_chosen_record():
	task = build_task(request(identify=IDENTIFY), 3)
	assert 'READ-ONLY: never type any of these' in task
	assert '"age": "36"' in task and 'Mary Smith' in task and 'Dayton, OH' in task
	assert 'If more than one record fits' in task and 'do NOT submit' in task
	assert task.rstrip().endswith('captcha, missing, picked, fitting.')
	# The page behind a confirmation link can be the real removal form with a list of people: the same facts, the
	# same rule, and the same report.
	confirm = build_task(request(identify=IDENTIFY).model_copy(update={'kind': 'confirm'}), 3)
	assert 'READ-ONLY: never type any of these' in confirm and 'do NOT submit' in confirm
	assert confirm.rstrip().endswith('captcha, missing, picked, fitting.')
	assert 'picked' not in build_task(request().model_copy(update={'kind': 'confirm'}), 3).rsplit('Finish with', 1)[1]


def test_without_facts_the_task_is_unchanged():
	task = build_task(request(), 3)
	assert 'READ-ONLY' not in task and 'picked' not in task


def test_the_facts_can_never_be_typed():
	req = request(identify=IDENTIFY)
	# The guard is built from `values` alone (agent.run_fill), so a relative's name, the age and an old city are refused.
	tools = GuardedTools(req.values)
	assert allowed_texts(req.values) == {'john smith', 'john.k7x2@mail.localhost', 'columbus', 'oh'}
	for text in ('Mary Smith', '36', 'Dayton, OH', 'Dayton'):
		assert asyncio.run(tools._check_input({'text': text}, None)) is not None
	assert asyncio.run(tools._check_input({'text': 'John Smith'}, None)) is None


def test_the_report_carries_the_chosen_record():
	r = FormReport.model_validate({'outcome': 'submitted', 'notes': 'Done.', 'picked': {'url': 'https://people.example/p/9', 'name': 'John Smith', 'age': 36, 'locations': ['Columbus, OH']}, 'fitting': 1})
	assert r.picked is not None and r.picked.age == 36 and r.picked.relatives == []
	assert FormReport(outcome='blocked', notes='Two records fit.').picked is None
	out = FillResult(outcome='submitted', finalUrl=None, screenshot=None, notes='', steps=1, model='m', seconds=1.0, picked=r.picked, fitting=r.fitting)
	assert out.model_dump()['picked']['name'] == 'John Smith' and out.model_dump()['fitting'] == 1
	# Older callers that send no facts get the same result shape, with nothing chosen.
	assert FillResult(outcome='failed', finalUrl=None, screenshot=None, notes='', steps=0, model='m', seconds=0).picked is None
