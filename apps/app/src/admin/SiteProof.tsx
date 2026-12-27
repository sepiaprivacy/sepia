import type { AdminSiteDetail } from '@sepia/contracts'

/**
 * PROOF GOES HERE: what a try left behind (the address, the page's own words, a picture), from the one field for it in the
 * contract, `AdminSiteDetail.proof`. It is null until that is built, and then nothing is drawn. It will show customers' details, so
 * it opens one try at a time, on a press, and the server writes that into the admin log.
 */
export function SiteProof({ proof }: { proof: AdminSiteDetail['proof'] }) {
  return proof
}
