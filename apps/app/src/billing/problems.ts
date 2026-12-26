// A purchase that did not end in a plan, in words. RevenueCat's own messages are for developers and never shown.
// Codes: https://www.revenuecat.com/docs/test-and-launch/errors (PURCHASES_ERROR_CODE, compared as the strings they are,
// so this file needs no native module and can be tested).

import type { PurchaseResult } from './types'

const LOST = 'The connection was lost. If you were charged, the plan starts by itself when you are back online. You do not need to buy it again.'

export function purchaseProblem(code: string | undefined, os: string): Exclude<PurchaseResult, { ok: true }> {
  const store = os === 'ios' ? 'The App Store' : 'Google Play'
  const account = os === 'ios' ? 'Apple Account' : 'Google account'
  const no = (message: string) => ({ ok: false as const, cancelled: false, message })
  switch (code) {
    case '1': // PURCHASE_CANCELLED
      return { ok: false, cancelled: true }
    case '20': // PAYMENT_PENDING: Ask to Buy, a card that is slow to answer, a bank that wants to ask
      return { ok: false, cancelled: false, pending: true }
    case '3': // PURCHASE_NOT_ALLOWED
      return no(`Purchases are turned off on this phone or for this ${account}. Nothing was charged.`)
    case '5': // PRODUCT_NOT_AVAILABLE_FOR_PURCHASE
      return no(`${store} does not offer this plan right now. Nothing was charged.`)
    case '6': // PRODUCT_ALREADY_PURCHASED
      return no(`This ${account} has this plan already. Choose Restore purchases to use it with this Sepia account.`)
    case '7': // RECEIPT_ALREADY_IN_USE
    case '13':
    case '40': // PURCHASE_BELONGS_TO_OTHER_USER
      return no(`The plan of this ${account} belongs to another Sepia account. Sign in with the email you used when you bought it.`)
    case '15': // OPERATION_ALREADY_IN_PROGRESS
      return no('A purchase is under way already. Finish it first.')
    case '2': // STORE_PROBLEM
    case '32': // PRODUCT_REQUEST_TIMED_OUT
      return no(`${store} has a problem right now. Try again in a few minutes.`)
    // From here on the store may have taken the money before something broke. RevenueCat keeps the purchase and sends it
    // again on the next start, so the person must hear neither "nothing was charged" nor "try again".
    case '10': // NETWORK
    case '35': // OFFLINE_CONNECTION
      return { ok: false, cancelled: false, unsure: true, message: LOST }
    case '0':
    case '8':
    case '9':
    case '12':
    case '16':
    case '29':
    case '33':
    case '37':
      return { ok: false, cancelled: false, unsure: true, message: 'The purchase could not be confirmed yet. If you were charged, the plan starts by itself. You do not need to buy it again.' }
    default:
      return no('The purchase did not go through.')
  }
}
