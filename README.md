# Sepia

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

### Marketing site

`apps/site` is the public website at sepiaprivacy.com: Astro, static output, a few hundred bytes of client JS. Plans,
features, competitors and brand tokens come from `@sepia/brand`; the registry numbers are computed at build time from
`packages/broker-data`; the sample letters are rendered with `@sepia/core`'s own templates.

```sh
pnpm --filter @sepia/site dev       # http://localhost:4321 (links to the app at http://localhost:8081)
pnpm --filter @sepia/site build     # astro check + static build into apps/site/dist
pnpm --filter @sepia/site preview   # serve the build on :4321 (stop with: pnpm --filter @sepia/site exec astro preview stop)
```

`PUBLIC_APP_URL` sets where "Sign in" and "Free audit" point (default `http://localhost:8081` in dev,
`https://app.sepiaprivacy.com` in builds). In production the site is built into the web image
(`deploy/Dockerfile.web`) and Caddy serves it at the apex domain, redirecting `www` (`SITE_HOST`, default
`sepiaprivacy.com`).

`prototype/` holds the first local-only experiments (a Python wrapper and a Vite dashboard). It is not part of the
product. Its dashboard design carries over into `apps/web`.

## Legal review before launch

`packages/core/src/laws.ts` and `packages/core/src/letters.ts` contain statements about the law and the letters sent
in users' names. Counsel reviews both. Laws whose citations are not yet verified are named in letters without a
section number.

## License

MIT, see [LICENSE](LICENSE). Use it, fork it, host it.

The name "Sepia Privacy" and the Sepia mascot artwork are not covered by the license: please use your own name and
art if you run your own copy, so people can tell the services apart.
