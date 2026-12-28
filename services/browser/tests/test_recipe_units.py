"""The rules of a recipe without a browser: what may be kept, which value a field is for, which choice may be made for somebody else."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.models import FillRequest
from app.recipe import Private, Recipe, RecipeControl, RecipeStep, asker_of, choice_ok, code_name, key_for, only_asks, option_for, place_of, plain, press_ok, same_place, step_ok, success_line, success_pattern

PERSON = {'fullName': 'Austin Tarrow', 'firstName': 'Austin', 'lastName': 'Tarrow', 'city': 'Austin', 'region': 'TX', 'email': 'austin.k7@mail.example', 'reference': 'req-11aa22bb'}
PRIVATE = Private(PERSON, {'name': 'Austin J Tarrow', 'relatives': ['Odalys Fenwright']})


@pytest.mark.parametrize('keys,label,key', [
	(['firstName', 'city'], 'City', 'city'), (['firstName', 'city'], 'First name', 'firstName'), (['firstName', 'city'], 'Details', None),
	(['email', 'agentEmail'], 'Your email', 'email'), (['email', 'agentEmail'], 'Email of the agent', 'agentEmail'), (['fullName', 'firstName'], 'Name', 'fullName'),
	(['fullName'], 'Name', 'fullName'), (['reference'], 'Case', 'reference'), ([], 'Name', None),
	# A model that put a value into the wrong field teaches nobody.
	(['lastName'], 'City', None), (['email'], 'Phone', None), (['fullName'], 'First name', None),
])
def test_which_value_a_field_is_for(keys, label, key):
	assert key_for(keys, label) == key


@pytest.mark.parametrize('label,question,ok', [
	('Delete my personal information', '', True), ('Do not sell or share my data', '', True), ('I am the consumer', 'Who is asking?', True), ('I am an authorized agent', '', True),
	('I agree to the privacy policy', '', True), ('I declare under penalty of perjury that this is true and correct', '', True), ('Yes', 'Shall we delete your data?', True),
	('Yes', '', False), ('Yes', 'Are you a California resident?', False), ('No', 'Are you a customer?', False), ('Texas', 'State', False), ('Texas resident', '', False),
	('I am 18 or older', '', False), ('I am the parent of a child', '', False), ('Female', 'Gender', False), ('Request under the CCPA', '', False), ('Delete my data (GDPR)', '', False), ('Mr', 'Title', False), ('', 'Delete?', False),
	# Consent to more than the request, and statements that are not true of everybody.
	('I agree to receive marketing emails', '', False), ('I consent to the sale of my data', '', False), ('I confirm I am over eighteen', '', False), ('I confirm that I live here', '', False),
	('Yes', 'Do you agree to receive offers?', False), ('No', 'Do you agree to receive offers?', False), ('Send me your newsletter', '', False), ('I agree that you share my request with partners', '', False),
	('I consent to the use of my personal information for research', '', False), ('I am over the age of consent', '', False), ('I do not want to opt out of the sale', '', False),
	('Opt out of the sale of my data', '', True), ("Don't share my personal information", '', True), ('Unsubscribe me from marketing and delete my data', '', True), ('I agree to the terms', '', True),
	('I certify that I am the consumer whose data is concerned', '', True), ('I understand that the deletion cannot be undone', '', True),
])
def test_which_choice_may_be_made_for_somebody_else(label, question, ok):
	assert choice_ok(label, question) is ok


def test_nothing_of_the_person_and_nothing_that_changes_stays_in_a_text():
	for text in ('Remove Tarrow, Austin', 'Welcome austin.k7@mail.example', 'Case req-11aa22bb', 'Related to Odalys', 'austin.k7'):
		assert PRIVATE.told_by(text), text
	assert not PRIVATE.told_by('Ask us to delete your data. Texas residents may appeal.')
	assert plain('Acme Data, Inc. deletes in 45 days', ['Acme Data', 'Acme']) == '~ deletes in # days'
	assert plain("I accept ACME's terms", ['Acme Data', 'Acme']) == "i accept ~'s terms"
	assert place_of('https://www.acme.com/webform/0f1e2d3c-aaaa-bbbb-cccc-000000000001/step2?who=austin#x') == ('acme.com', '/webform/*/step#')
	assert place_of('https://acme.example/r/8812334455/') == ('acme.example', '/r/*')
	assert same_place('acme.com', '/r/*', 'https://www.acme.com/r/123456?x=1') and not same_place('acme.example', '/r', 'https://acme.example/s')
	assert not same_place('acme.example', '/r', 'https://evil.example/r')
	assert [code_name(n) for n in ('Email', 'field_3', 'x8f3a9c2d11', 'form[12345]')] == ['email', 'field_#', '', '']


@pytest.mark.parametrize('quote,after,want', [
	('AC-1234', 'Hello\nYour request has been received. Reference AC-1234.\nImprint', 'your request has been received. reference *'),
	('Thank you, Austin Tarrow', 'Thank you, Austin Tarrow! We will delete your data within 45 days.', 'thank you, *! we will delete your data within * days.'),
	('Check your email', 'Check your email austin.k7@mail.example to verify the request', 'check your email * to verify the request'),
	# Too little to know it by, bad news, and what stood there before.
	('Welcome', 'Welcome', None), ('Success', 'Success', None), ('Your request could not be received', 'Your request could not be received', None), ('We received your request in the past', 'We received your request in the past', None),
])
def test_what_a_success_page_says(quote, after, want):
	assert success_pattern(quote, after, 'We received your request in the past', PRIVATE) == want


def test_the_success_line_is_found_again_and_only_when_it_is_new():
	p = 'your request has been received. reference *'
	page = 'Acme\nYour request has been received. Reference ZZ-9.\n'
	assert success_line(p, page, '') == 'Your request has been received. Reference ZZ-9.'
	assert success_line(p, page, page) is None
	assert success_line(p, 'Your request has been received. Reference', '') is None
	assert success_line('your request * been received by us', 'Your request could not been received by us', '') is None


def test_the_asker_and_the_options():
	assert [asker_of({'submitterRole': r}) for r in ('', 'the consumer (myself)', 'authorized agent', 'parent or legal guardian of the consumer', 'legal representative of the consumer')] == ['person', 'self', 'agent', 'parent', 'representative']
	assert option_for(['Choose', 'Texas', 'Nevada'], 'region', 'TX') == 'Texas' and option_for(['TX', 'Texas'], 'region', 'TX') is None and option_for(['Nevada'], 'region', 'TX') is None


@pytest.mark.parametrize('kind,label,name', [('password', 'Password', ''), ('file', 'Letter', ''), ('text', 'SSN', ''), ('text', 'Number', 'card_number'), ('text', "Driver's license", ''), ('text', 'Type the letters', 'captcha')])
def test_no_step_goes_into_a_forbidden_field(kind, label, name):
	assert not step_ok(RecipeStep(field=0, value='fullName'), RecipeControl(kind=kind, label=label, name=name))


def test_a_recipe_has_no_place_for_anything_else():
	page = {'domain': 'acme.example', 'path': '/form', 'controls': [{'kind': 'text', 'label': 'name'}], 'words': '0' * 16, 'steps': [{'field': 0, 'value': 'fullName'}], 'press': {'kind': 'button', 'label': 'send'}}
	ok = {'asker': 'self', 'pages': [page], 'success': 'your request has been received'}
	Recipe.model_validate(ok)
	for bad in ({'text': 'Austin'}, {'steps': [{'field': 1, 'value': 'fullName'}]}, {'steps': [{'field': 0, 'value': 'Austin Tarrow'}]}, {'steps': [{'field': 0}]}, {'steps': [{'field': 0, 'value': 'fullName', 'tick': True}]}, {'words': None}, {'script': 'x'}):
		with pytest.raises(ValidationError):
			Recipe.model_validate({**ok, 'pages': [{**page, **bad}]})
	# One that cannot be read is left out; the form is filled in all the same.
	req = FillRequest.model_validate({'url': 'https://acme.example/form', 'values': {}, 'goal': 'g', 'recipes': [{'id': 'a', 'recipe': {**ok, 'version': 2}}, {'id': 'b', 'recipe': ok}, 7]})
	assert [r.id for r in req.recipes] == ['b']


def test_the_example_the_other_side_reads_is_one_of_ours():
	"""recipe_example.json was written by a real run. packages/db and apps/api test with it, so a change of the shape shows on both sides."""
	import json
	from pathlib import Path

	raw = json.loads((Path(__file__).parent / 'recipe_example.json').read_text())
	assert Recipe.model_validate(raw).model_dump() == raw


@pytest.mark.parametrize('label,beside,ok', [
	('Submit', [], True), ('Your privacy choices', ['Imprint', 'My account'], True), ('I am the consumer', ['I am an authorized agent'], True), ('Submit request', ['Cancel'], True),
	('Submit as Nevada resident', [], False), ('I am a Nevada resident', [], False), ('NV', [], False), ('Continue', ['I am a Nevada resident'], False), ('Continue', ['California', 'Texas'], False), ('Everybody else', ['EU residents'], False),
	('Yes', [], False), ('I am over eighteen', [], False), ('Submit and get offers', [], False), ('', [], False), ('OK', [], True),
])
def test_which_button_may_be_pressed_for_somebody_else(label, beside, ok):
	assert press_ok(label, beside) is ok


@pytest.mark.parametrize('option,ok', [('', True), ('Choose', True), ('- Select one -', True), ('Please select your state of residence', True), ('--', True), ('Nevada resident', False), ('Select Nevada', False), ('Delete my data', False), ('Yes', False)])
def test_which_option_answers_nothing(option, ok):
	assert only_asks(option) is ok


@pytest.mark.parametrize('first', ['Jo', 'Al', 'Ed', 'Li'])
def test_a_short_name_is_a_name(first):
	p = Private({'fullName': f'{first} A Tarrow', 'firstName': first, 'lastName': 'Tarrow', 'region': 'NV', 'email': 'x.k7@mail.example'}, {'places': ['Fallon, NV', 'Reno, CA']})
	assert p.told_by(f'Hello {first}') and p.told_by(f'/removed/{first.lower()}-t') and not p.told_by('Read all about a joke edited lightly')
	assert not p.told_by('Ask for a copy')
	line = f'Thanks {first}, your request has been received.'
	assert success_pattern('request has been received', line, '', p) == 'thanks *, your request has been received.'
	for more in (f'Thanks {first} A. Tarrow, your request has been received.', 'Your Nevada privacy request has been received.', 'Your NV privacy request has been received.', 'Your California privacy request has been received.'):
		kept = success_pattern('request has been received', more, '', p)
		assert kept and not any(w in kept for w in (first.lower() + ' ', 'tarrow', 'nevada', 'nv ', 'california', ' a.')), kept
		assert success_line(kept, 'Thanks Ilse Marrowby, your request has been received.' if more.startswith('Thanks') else 'Your Oregon privacy request has been received.', '')


def test_a_token_in_an_address_is_never_kept():
	for part in ('aB3xK9Qz', 'x7k2m9', 'kqzvbnmtrw', '1234', '7', 'x7-k2-m9', 'case-4471', 'xKqTRbWmZpLdVn'):
		assert place_of(f'https://acme.example/r/{part}') == ('acme.example', '/r/*'), part
	for part in ('request-form', 'do-not-sell-my-info', 'donotsellmypersonalinformation', 'form2.html', 'step-2'):
		assert '*' not in place_of(f'https://acme.example/{part}')[1], part
