// The App Store listing for `eas metadata:push` (https://docs.expo.dev/eas/metadata/). The words are in apple.json and
// apple-review-notes.txt. This adds what may not be in the repo: who App Review can call, the legal entity and the demo
// account's key, all from the environment of the computer that pushes. README.md says how.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const listing = require('./apple.json')

const NEEDED = ['PUBLIC_LEGAL_ENTITY', 'STORE_CONTACT_FIRST_NAME', 'STORE_CONTACT_LAST_NAME', 'STORE_CONTACT_PHONE', 'STORE_CONTACT_EMAIL', 'REVIEW_EMAIL', 'REVIEW_KEY']

module.exports = () => {
  const env = process.env
  const missing = NEEDED.filter((name) => !env[name]?.trim())
  if (missing.length) throw new Error(`Set ${missing.join(', ')} before pushing the listing (apps/app/store/README.md)`)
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
        notes: readFileSync(join(__dirname, 'apple-review-notes.txt'), 'utf8').trim(),
      },
    },
  }
}
