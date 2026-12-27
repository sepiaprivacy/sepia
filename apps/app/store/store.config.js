// The App Store listing for `eas metadata:push` (https://docs.expo.dev/eas/metadata/). The words are in apple.json and
// apple-review-notes.txt. This adds what may not be in the repo: who App Review can call, the legal entity and the demo
// account's key, all from the environment of the computer that pushes. README.md says how. It also stops while something a
// reviewer would refuse the app for is still open (`notReady`).
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const listing = require('./apple.json')

const NEEDED = ['PUBLIC_LEGAL_ENTITY', 'STORE_CONTACT_FIRST_NAME', 'STORE_CONTACT_LAST_NAME', 'STORE_CONTACT_PHONE', 'STORE_CONTACT_EMAIL', 'REVIEW_EMAIL', 'REVIEW_KEY', 'TRACKING_ANSWER_DATE']
const brand = (file) => readFileSync(join(__dirname, '../../../packages/brand/src', file), 'utf8')

/** What our own pages still say, or do not say yet. Each is one line in packages/brand, changed when it is true. */
function notReady(legal = brand('legal.ts'), plans = brand('plans.ts')) {
  const open = []
  if (!/COUNSEL_REVIEWED = true/.test(legal)) open.push('the privacy policy says that no lawyer has reviewed it (COUNSEL_REVIEWED)')
  if (!/PROCESSORS_BOUND = true/.test(legal)) open.push('the privacy policy does not confirm that the companies we use protect the data equally, guideline 5.1.1(i) (PROCESSORS_BOUND)')
  if (!/PHONE_APPS = '(review|out)'/.test(plans)) open.push('the site says that there are no phone apps (PHONE_APPS)')
  return open
}

function withContact(env) {
  // The answer to "do you track?" rests on what App Review said about letters to data brokers (docs/store-review.md).
  const notes = readFileSync(join(__dirname, 'apple-review-notes.txt'), 'utf8').trim().replace('and for nothing else.', `and for nothing else. We asked App Review about this on ${env.TRACKING_ANSWER_DATE}.`)
  return {
    ...listing,
    apple: {
      ...listing.apple,
      copyright: `${new Date().getFullYear()} ${env.PUBLIC_LEGAL_ENTITY}`,
      review: {
        firstName: env.STORE_CONTACT_FIRST_NAME,
        lastName: env.STORE_CONTACT_LAST_NAME,
        phone: env.STORE_CONTACT_PHONE,
        email: env.STORE_CONTACT_EMAIL,
        demoRequired: true,
        demoUsername: env.REVIEW_EMAIL,
        demoPassword: env.REVIEW_KEY,
        notes,
      },
    },
  }
}

module.exports = () => {
  const missing = NEEDED.filter((name) => !process.env[name]?.trim())
  if (missing.length) throw new Error(`Set ${missing.join(', ')} before pushing the listing (apps/app/store/README.md)`)
  const open = notReady()
  if (open.length) throw new Error(`Not ready for App Review: ${open.join('; ')}. See docs/store-review.md "Open"`)
  return withContact(process.env)
}
Object.assign(module.exports, { notReady, withContact })
