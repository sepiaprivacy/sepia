"""Run one form job against a real URL with fake values, print the result and save the screenshot.

    uv run python scripts/try_form.py https://www.example-broker.com/optout
    uv run python scripts/try_form.py URL --model google/gemini-helium --headed --out /tmp/shot.png
    uv run python scripts/try_form.py --fixture form-hcaptcha      # local fixture page instead of a real site

The fake identity below is not a real person. Do not put real personal data here: this submits the form for real.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

FAKE_VALUES = {
	'fullName': 'Jordan Testperson',
	'firstName': 'Jordan',
	'lastName': 'Testperson',
	'email': 'jordan.testperson@example.com',
	'otherEmails': [],
	'city': 'Sacramento',
	'region': 'California',
	'country': 'United States',
	'requestText': 'Please delete all personal information you hold about me and stop selling or sharing it, under the '
	'California Consumer Privacy Act (Cal. Civ. Code 1798.105 and 1798.120). Reference BH-TEST-0001.',
}


def main() -> int:
	ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	ap.add_argument('url', nargs='?')
	ap.add_argument('--fixture', help='serve tests/fixture_site.py and use this page (form, form-dob, form-hcaptcha)')
	ap.add_argument('--model', help='OpenRouter model id (default: BROWSER_MODEL)')
	ap.add_argument('--goal', default='Submit a deletion and do-not-sell request')
	ap.add_argument('--timeout', type=int, default=300)
	ap.add_argument('--headed', action='store_true', help='show the browser window (sets BROWSER_HEADLESS=false)')
	ap.add_argument('--values', help='JSON file with values to use instead of the built-in fake identity')
	ap.add_argument('--out', default='try_form.png', help='where to save the final screenshot')
	args = ap.parse_args()
	if not args.url and not args.fixture:
		ap.error('give a URL or --fixture')
	if args.headed:
		os.environ['BROWSER_HEADLESS'] = 'false'

	from app.agent import run_fill
	from app.config import Settings
	from app.models import FillRequest

	values = json.loads(Path(args.values).read_text()) if args.values else FAKE_VALUES
	site = None
	url = args.url
	if args.fixture:
		from tests.fixture_site import start_fixture_site

		site = start_fixture_site()
		url = f'{site.base_url}/{args.fixture.lstrip("/")}'

	req = FillRequest(url=url, values=values, goal=args.goal, model=args.model, timeoutSeconds=args.timeout)
	res = asyncio.run(run_fill(req, Settings.from_env()))

	shot = res.screenshot
	if shot:
		Path(args.out).write_bytes(base64.b64decode(shot))
	summary = res.model_dump()
	summary['screenshot'] = f'{args.out} ({len(base64.b64decode(shot))} bytes)' if shot else None
	print(json.dumps(summary, indent=2))
	if site:
		print('fixture submissions:', json.dumps([s.fields for s in site.submissions], indent=2))
		site.close()
	return 0 if res.outcome == 'submitted' else 1


if __name__ == '__main__':
	raise SystemExit(main())
