# Broker Hub

A hosted service that gets people's personal data deleted from data brokers, end to end. The design is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Status

| Phase | What | State |
|---|---|---|
| P0 | `packages/core`: law table, letters, request state machine, inbound authenticity checks | ✅ built and tested |
| P0 | `packages/broker-data`: broker list built from the official California registry (Oregon and Texas from manual exports) | ✅ 603 brokers |
| P1 | Mail loop: per-user alias, sending, receiving, reply reader | next |
| P2 | `apps/web`: auth, onboarding, dashboard, durable workflows | |
| P3 | Browser forms, CAPTCHA, verification links | |
| P4 | Escalation packets, re-requests, MCP, billing | |

## Develop

```sh
pnpm install
pnpm test            # vitest
pnpm typecheck
pnpm sync:brokers    # refresh packages/broker-data/data/brokers.json from the registries
```

`prototype/` holds the first local-only experiments (a Python wrapper and a Vite dashboard). It is not part of the
product. Its dashboard design carries over into `apps/web`.

## Legal review before launch

`packages/core/src/laws.ts` and `packages/core/src/letters.ts` contain statements about the law and the letters sent
in users' names. Counsel reviews both. Laws whose citations are not yet verified are named in letters without a
section number.
