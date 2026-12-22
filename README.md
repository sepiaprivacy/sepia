# Sepia

A hosted service that gets people's personal data deleted from data brokers, end to end. The design is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Status

| Phase | What | State |
|---|---|---|
| P0 | `packages/core`: law table, letters, request state machine, inbound authenticity checks | ✅ built and tested |
| P0 | `packages/broker-data`: broker list built from the official California registry (Oregon and Texas from manual exports), merged with the f-ck_data_brokers dataset | ✅ 1,009 companies: 844 brokers we write to (721 for a US resident), 72 platforms and phone companies |
| P1 | Mail loop: per-user alias, sending, receiving, reply reader | next |
| P2 | `apps/web`: auth, onboarding, dashboard, durable workflows | |
| P3 | Browser forms, CAPTCHA, verification links | |
| P4 | Escalation packets, re-requests, MCP, billing | |

## Develop

```sh
pnpm install
pnpm test            # vitest
pnpm typecheck
pnpm sync:brokers    # refresh packages/broker-data/data/registry.json from the registries, then merge into brokers.json
pnpm --filter @sepia/broker-data import   # redo only the merge with the vendored f-ck_data_brokers files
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

Blog posts are Markdown files in `apps/site/src/content/blog`; the file name is the URL.

```sh
pnpm --filter @sepia/site post "My title"   # creates the file as a draft
```

Drafts show on the dev server and are left out of builds. To publish, remove `draft: true` and push to `main`. Images can
sit next to the post (`![Alt text](./photo.png)`). For a YouTube video, paste an iframe pointing at
`https://www.youtube-nocookie.com/embed/<id>`.

## Legal review before launch

`packages/core/src/laws.ts` and `packages/core/src/letters.ts` contain statements about the law and the letters sent
in users' names. Counsel reviews both. Laws whose citations are not yet verified are named in letters without a
section number.

## License

MIT, see [LICENSE](LICENSE). Use it, fork it, host it.

The broker list includes data from [f-ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) (MIT, copyright
the fuck_data_brokers contributors), vendored with its license in `packages/broker-data/data/vendor/f-ck_data_brokers`.

The name "Sepia Privacy" and the Sepia mascot artwork are not covered by the license: please use your own name and
art if you run your own copy, so people can tell the services apart.
