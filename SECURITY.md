# Security

Sepia handles people's names, addresses and mail. If you find a way to read or change someone's data, send letters
in someone's name, or get past a check in this code, we want to know before anyone else does.

## Reporting a vulnerability

Email **security@sepiaprivacy.com**. Please do not open a public issue for a security problem.

If you run your own copy for other people, replace this address with your own.

Include what you can:

- what you found and where (file, route, or the URL of the hosted service),
- how to reproduce it,
- what an attacker could do with it.

What to expect:

- We aim to reply within two working days.
- We will tell you whether we can reproduce it, what we plan to do, and when a fix ships.
- Fixes are listed in [CHANGELOG.md](CHANGELOG.md) under "Security", so people who self-host know to update. We
  credit you there unless you ask us not to.

There is no bug bounty.

## Testing

- **Your own self-hosted copy:** test it as hard as you like.
- **The hosted service:** only use accounts and data that are your own. Do not read, change or delete other people's
  data, do not send mail to brokers or anyone else in another person's name, do not run load or denial-of-service
  tests, and do not use social engineering against the people who run it.

## What matters most

- Reading or changing another person's data (profiles, requests, mail, screenshots, exports).
- Sending a letter, a form or an opt-out for someone who did not ask.
- Getting the agent to act on content from a broker's email or web page (prompt injection) in a way the tools
  should have refused: opening a link off the broker's domain, typing a value it was not given, uploading a file.
- Self-hosted: another website or another device reaching the local API or the browser service.
- Secrets or personal data in logs.

## Supported versions

Fixes go to `main` and into the next tagged release. Older tags are not patched: update to the newest release
(docs/self-host.md "Updating").
