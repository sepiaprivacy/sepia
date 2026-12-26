// What each app may show about plans. The reasoning, with the text of each rule, is in docs/billing.md "What each app
// may show". Read again before changing a line here:
//   Apple   https://developer.apple.com/app-store/review/guidelines/#payments (3.1.1, 3.1.1(a), 3.1.3(b))
//   Google  https://support.google.com/googleplay/android-developer/answer/9858738 and /10281818

import { Platform } from 'react-native'

export interface StoreRules {
  /**
   * An access code can be entered, and is named as a way to get a plan. Not on an iPhone: "Apps may not use their own
   * mechanisms to unlock content or functionality, such as license keys" (3.1.1), in the United States too. A plan from
   * a code used on the web works there like any other (3.1.3(b)); the API refuses a code sent by the iPhone app.
   */
  codes: boolean
  /**
   * The prices published on our site. In a phone app a price is the one the store gives, or none: Google wants it to
   * match its own payment screen, and nobody there can buy at the other one.
   */
  publishedPrices: boolean
  /** A link to where a web subscription is changed or canceled. In a phone app that page could lead to another way to pay. */
  webBilling: boolean
}

export const rulesFor = (os: string): StoreRules => ({ codes: os !== 'ios', publishedPrices: os === 'web', webBilling: os === 'web' })

export const rules = rulesFor(Platform.OS)
