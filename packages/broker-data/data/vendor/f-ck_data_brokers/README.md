# f-ck_data_brokers (vendored)

A copy of the data files from [gary23w/f-ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers), used under
the MIT License (see [LICENSE](LICENSE), copyright the fuck_data_brokers contributors).

- Upstream commit: `c91e3b31bab1463c6e178965f6981d2fe906f00e` (2026-12-21)
- Files, unchanged, from `src/fuck_data_brokers/data/`: `brokers.json`, `more_brokers.json`, `platforms.json`,
  `telecom.json`

`pnpm sync:brokers` (or `pnpm --filter @sepia/broker-data import`, which skips the registry download) merges them
into `../../brokers.json` with `src/vendor.ts`:

- `brokers.json` is the list itself: the California, Oregon and Texas registries, brokers they found and checked by
  hand (mostly EU and UK), platforms and phone companies. `same_as` entries are folded into the entry they name.
- `more_brokers.json` supplies the corrections their tool applies: `dead` addresses are dropped, `left_out` entries
  are skipped, `found` addresses and pages replace registry ones, and `regional` adds companies that only cover places
  we have no law for (kept with an empty `only`, so nobody is written to them yet).
- `platforms.json` and `telecom.json` are kept for the later "delete my old accounts" and phone-company features;
  their entries are already in `brokers.json` and are tagged `platform` and `telecom`, never written to automatically.

Nothing is fetched at build time or at runtime. To update: download the four files and the LICENSE at a new commit,
replace them here, change the commit above, run the import and review the diff of `../../brokers.json`.
