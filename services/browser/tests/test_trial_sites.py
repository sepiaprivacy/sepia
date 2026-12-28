"""The invented sites of the trial behave as its cases assume, and the browser in front of them can reach nothing else."""

from __future__ import annotations

from app import providers

from .trial_sites import DAY, World, hits, near, query_fits
from .trial_service import keep_inside

DALE = {'id': 'r1', 'site': 'homerolls', 'name': 'Dale Lindsey', 'age': 46, 'city': 'Reno, NV', 'past': ['Salem, OR'], 'relatives': ['Orla Tarrow'], 'mine': True, 'indexed': True}


def world(*records, **more) -> World:
	w = World()
	w.load({'records': list(records), **more})
	return w


def test_a_site_lists_by_name_and_place_and_one_letter_off():
	w = world(DALE, {**DALE, 'id': 'r2', 'name': 'Dale Lindsay', 'city': 'Elko, NV', 'past': []}, {**DALE, 'id': 'r3', 'site': 'kinledger'})
	assert [r['id'] for r in w.find('homerolls', 'Dale Lindsey', 'Reno, NV')] == ['r1']
	assert [r['id'] for r in w.find('homerolls', 'dale lindsey', 'NV')] == ['r1', 'r2']
	assert [r['id'] for r in w.find('homerolls', 'Dale Lindsey', 'Salem, OR')] == ['r1']
	assert w.find('homerolls', 'Orla Tarrow', '') == [] and [r['id'] for r in w.find('kinledger', 'Dale Lindsey', '')] == ['r3']
	assert near('lindsey', 'lindsay') and near('lindsey', 'linsey') and not near('lindsey', 'lindqvist') and not near('ann', 'anne')


def test_a_removal_takes_its_days_and_a_listing_can_come_back():
	w = world(DALE, {**DALE, 'id': 'r2', 'after': {'id': 'r1', 'days': 3}}, sites={'homerolls': {'days': 2}})
	url = w.address(w.records['r1'])
	assert w.request_removal('kinledger', url, 'person') is None
	w.request_removal('homerolls', url, 'person')
	assert [r['id'] for r in w.on('homerolls')] == ['r1']
	w.shift = 3 * DAY
	assert w.on('homerolls') == []
	w.shift = 6 * DAY
	assert [r['id'] for r in w.on('homerolls')] == ['r2']


def test_the_engines_take_operators_at_their_word():
	doc, host = 'Dale Lindsey, Age 46 - Reno, NV. Related to Orla Tarrow.', 'homerolls.example'
	for query, fits in (('"Dale Lindsey" ("Boise, ID" OR "Reno, NV") address site:homerolls.example', True), ('"Dale Lindsey" "Boise, ID"', False), ('"Dale Lindsey" (site:a.example OR site:homerolls.example)', True), ('"Dale Lindsey" -site:homerolls.example', False)):
		assert query_fits(query, doc, host) is fits, query
	assert len(hits(world(DALE), '"Dale Lindsey"')) == 1 and hits(world({**DALE, 'indexed': False}), '"Dale Lindsey"') == []


def test_every_name_leads_to_the_invented_sites(monkeypatch, tmp_path):
	monkeypatch.setattr(providers, '_profile_kwargs', providers._profile_kwargs)
	keep_inside(4443)
	assert '--host-resolver-rules=MAP * 127.0.0.1:4443' in providers._profile_kwargs(tmp_path, [])['args']
