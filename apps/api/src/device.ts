// How a signed-in device is described to its owner. The functions live in @sepia/core, so the one-off that rewrites
// sessions stored before this rule (packages/db backfill.ts) uses the same ones.
export { describeDevice, ipHint } from '@sepia/core'
